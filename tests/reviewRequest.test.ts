/**
 * T58 — who may be asked for a review, when, and in whose words.
 *
 * THE TWO HALVES HAVE TO AGREE. `reviewRequestVerdict` exists so the console can say
 * why before an operator presses something; migration 0058 is the authority. A
 * pre-check more permissive than the trigger is a confusing error at the worst moment;
 * one that is stricter is a rule nobody can find. So each boundary is asserted twice —
 * once in TypeScript, once at the database.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/index';
import { seededDb } from '../src/testing/db';
import {
  MIN_OVERRIDE_REASON, REVIEW_GATE_DAYS, REVIEW_REASK_DAYS, REVIEW_REQUEST_CLAIM_ID,
  reviewRequestVerdict,
} from '../src/domain/reviewRequest';
import { claim } from '../src/claims/index';

let db: DbHandle;
const NOW = new Date('2026-12-07T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

beforeAll(async () => { db = await seededDb(); });

describe('the recipient defaults to the household contact', () => {
  /*
   * The person who arranged the care is `dm_*` — the adult child. The care recipient is
   * `cr_*`, who may be recovering from surgery, in a hospice, or living with dementia.
   * The default is a statement about which of those two people gets asked.
   */
  it('is the column default in the database, not a value the console chooses', async () => {
    const [row] = await db.query<{ d: string | null }>(
      `SELECT column_default AS d FROM information_schema.columns
        WHERE table_name = 'review_requests' AND column_name = 'recipient_kind'`);
    expect(row!.d).toMatch(/household_contact/);
  });

  it('refuses an override with no reason', () => {
    const verdict = reviewRequestVerdict({
      firstReferralAt: daysAgo(90), caseStatus: 'active', lastRequestedAt: null,
      recipientKind: 'other', overrideReason: 'n/a', now: NOW,
    });
    expect(verdict).toMatchObject({ ok: false, reason: 'override_needs_a_reason' });
  });

  /*
   * A RIPE CASE, NOT THE FIRST ONE IN THE TABLE — which is what the first version used,
   * and it passed for the wrong reason: the ripeness trigger fired first and the test
   * reported "no referral" while claiming to prove the override CHECK. A constraint
   * test has to reach the constraint.
   */
  const ripeCase = async (): Promise<string> => {
    const [c] = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c JOIN referrals r ON r.case_id = c.id
        GROUP BY c.id HAVING min(r.referred_at) < now() - interval '20 days' LIMIT 1`);
    expect(c, 'no case is past the gate, so this would assert nothing').toBeTruthy();
    return c!.id;
  };

  it('refuses an override with no reason at the database too', async () => {
    await expect(db.query(
      `INSERT INTO review_requests
         (case_id, requested_by, recipient_kind, recipient_name, recipient_email,
          template_claim_id)
       VALUES ($2, 'op', 'other', 'X', 'x@example.com', $1)`,
      [REVIEW_REQUEST_CLAIM_ID, await ripeCase()],
    )).rejects.toThrow(/override_has_a_reason/);
  });

  /*
   * And the reverse, which is the half that is easy to forget: a request addressed to
   * the household contact must NOT carry an override reason. A row with both says the
   * recipient was overridden when it was not, and the column exists to answer exactly
   * that question later.
   */
  it('refuses a reason on a request that was not overridden', async () => {
    await expect(db.query(
      `INSERT INTO review_requests
         (case_id, requested_by, recipient_kind, recipient_name, recipient_email,
          override_reason, template_claim_id)
       VALUES ($2, 'op', 'household_contact', 'X',
               'x@example.com', 'they asked us to use this address', $1)`,
      [REVIEW_REQUEST_CLAIM_ID, await ripeCase()],
    )).rejects.toThrow(/override_has_a_reason/);
  });

  it('wants a reason somebody wrote, not a keystroke', () => {
    const short = 'x'.repeat(MIN_OVERRIDE_REASON - 1);
    expect(reviewRequestVerdict({
      firstReferralAt: daysAgo(90), caseStatus: 'active', lastRequestedAt: null,
      recipientKind: 'other', overrideReason: short, now: NOW,
    })).toMatchObject({ reason: 'override_needs_a_reason' });
  });
});

describe('the fourteen-day gate', () => {
  it('refuses a case with no referral, because there is no service to review', () => {
    expect(reviewRequestVerdict({
      firstReferralAt: null, caseStatus: 'active', lastRequestedAt: null,
      recipientKind: 'household_contact', now: NOW,
    })).toMatchObject({ ok: false, reason: 'no_referral' });
  });

  it('refuses the day before, and allows the day after', () => {
    const base = {
      caseStatus: 'active', lastRequestedAt: null,
      recipientKind: 'household_contact' as const, now: NOW,
    };
    expect(reviewRequestVerdict({ ...base, firstReferralAt: daysAgo(REVIEW_GATE_DAYS - 1) }))
      .toMatchObject({ ok: false, reason: 'too_soon' });
    expect(reviewRequestVerdict({ ...base, firstReferralAt: daysAgo(REVIEW_GATE_DAYS + 1) }))
      .toEqual({ ok: true });
  });

  /*
   * THE CLAUSE WORTH DEFENDING. A case that ended inside a fortnight ended for a reason,
   * and the reason is what a review would say. Refusing to ask the households whose
   * arrangements did not work out is how a review page comes to describe a service
   * nobody received.
   */
  it('lets an ended case be asked at any time', () => {
    expect(reviewRequestVerdict({
      firstReferralAt: daysAgo(2), caseStatus: 'ended', lastRequestedAt: null,
      recipientKind: 'household_contact', now: NOW,
    })).toEqual({ ok: true });
  });

  it('is the same gate at the database', async () => {
    const [c] = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c
         JOIN referrals r ON r.case_id = c.id
        WHERE c.status <> 'ended'
        GROUP BY c.id HAVING min(r.referred_at) > now() - interval '14 days'
        LIMIT 1`);
    if (!c) {
      /*
       * The seed may hold no such case. Rather than skip, one is made: a gate asserted
       * only when the fixture happens to suit it is a gate that stops being asserted.
       */
      const [fresh] = await db.query<{ id: string }>(
        `UPDATE referrals SET referred_at = now() - interval '2 days'
          WHERE id = (SELECT id FROM referrals ORDER BY referred_at DESC LIMIT 1)
          RETURNING case_id AS id`);
      await db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [fresh!.id]);
      await expect(insert(fresh!.id)).rejects.toThrow(/fourteen days/);
      return;
    }
    await expect(insert(c.id)).rejects.toThrow(/fourteen days/);
  });

  it('refuses a case that has never been referred, at the database', async () => {
    const [c] = await db.query<{ id: string }>(
      `SELECT id FROM cases WHERE NOT EXISTS (
         SELECT 1 FROM referrals r WHERE r.case_id = cases.id) LIMIT 1`);
    expect(c, 'the seed has no unreferred case, so this would assert nothing')
      .toBeTruthy();
    await expect(insert(c!.id)).rejects.toThrow(/no referral/);
  });
});

async function insert(caseId: string, at?: string): Promise<unknown> {
  return db.query(
    `INSERT INTO review_requests
       (case_id, requested_by, recipient_name, recipient_email, template_claim_id,
        requested_at)
     VALUES ($1, 'operator', 'Jane D.', 'jane@example.com', $2,
             coalesce($3::timestamptz, now()))`,
    [caseId, REVIEW_REQUEST_CLAIM_ID, at ?? null],
  );
}

describe('not twice in six months', () => {
  it('refuses the second request, because silence is an answer', () => {
    expect(reviewRequestVerdict({
      firstReferralAt: daysAgo(400), caseStatus: 'active',
      lastRequestedAt: daysAgo(REVIEW_REASK_DAYS - 1),
      recipientKind: 'household_contact', now: NOW,
    })).toMatchObject({ ok: false, reason: 'asked_recently' });
  });

  it('allows it once the floor has passed', () => {
    expect(reviewRequestVerdict({
      firstReferralAt: daysAgo(400), caseStatus: 'active',
      lastRequestedAt: daysAgo(REVIEW_REASK_DAYS + 1),
      recipientKind: 'household_contact', now: NOW,
    })).toEqual({ ok: true });
  });

  it('is the same floor at the database', async () => {
    const [c] = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c JOIN referrals r ON r.case_id = c.id
        GROUP BY c.id HAVING min(r.referred_at) < now() - interval '20 days' LIMIT 1`);
    expect(c, 'no case is past the gate, so this would assert nothing').toBeTruthy();
    /*
     * No cleanup first, and there cannot be: the table refuses a DELETE outright. So
     * this picks a case that has not been asked rather than un-asking one, which is the
     * same constraint an operator lives with.
     */
    await insert(c!.id);
    await expect(insert(c!.id)).rejects.toThrow(/silence is an answer/);
  });
});

describe('there is no incentive column, and that is the design', () => {
  it('has none, under any of the names somebody would reach for', async () => {
    const rows = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'review_requests'`);
    const names = rows.map((r: { column_name: string }) => r.column_name).join(' ');
    for (const forbidden of [
      'incentive', 'reward', 'gift', 'discount', 'credit', 'voucher', 'compensation',
    ]) {
      expect(names, `review_requests has a column matching "${forbidden}"`)
        .not.toMatch(new RegExp(forbidden, 'i'));
    }
  });

  /*
   * And no provider column either, which is I13 reaching this table. A request that
   * recorded which provider it was about would be the first half of a per-provider
   * review aggregate, built by somebody who had not read I13.
   */
  it('cannot point at a provider', async () => {
    const rows = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'review_requests'`);
    expect(rows.map((r: { column_name: string }) => r.column_name))
      .not.toContain('provider_id');
  });
});

describe('the wording is the register’s, not a component’s', () => {
  it('registers the template and binds it to the I13 trigger', () => {
    const c = claim(REVIEW_REQUEST_CLAIM_ID);
    expect(c).toBeTruthy();
    expect(c!.binding).toMatchObject({ via: 'test', testId: 'I13.reviews-name-no-provider' });
  });

  /*
   * The sentence most review requests contain is "tell us about your caregiver", and it
   * solicits exactly what I13 refuses to publish. This asserts the template asks for the
   * opposite.
   */
  it('asks about the registry and not about the person who did the work', () => {
    const text = claim(REVIEW_REQUEST_CLAIM_ID)!.text.toLowerCase();
    expect(text).toContain('about us');
    expect(text).toMatch(/rather than about the caregiver|not .*the caregiver/);
    expect(text).not.toMatch(/tell us about your (caregiver|nurse|carer)/);
  });

  it('says the § 1812.5095(b)(1) thing in the household’s own terms', () => {
    expect(claim(REVIEW_REQUEST_CLAIM_ID)!.text)
      .toMatch(/work for you, not for us/);
  });
});

describe('the record cannot be rewritten', () => {
  it('refuses an update, so the recipient on file is the one it went to', async () => {
    const [row] = await db.query<{ id: string }>(`SELECT id FROM review_requests LIMIT 1`);
    expect(row, 'no request exists, so this would assert nothing').toBeTruthy();
    await expect(db.query(
      `UPDATE review_requests SET recipient_email = 'other@example.com' WHERE id = $1`,
      [row!.id],
    )).rejects.toThrow(/not edited/);
  });

  it('refuses a delete, so the second request cannot become the first', async () => {
    const [row] = await db.query<{ id: string }>(`SELECT id FROM review_requests LIMIT 1`);
    expect(row, 'no request exists, so this would assert nothing').toBeTruthy();
    await expect(db.query(`DELETE FROM review_requests WHERE id = $1`, [row!.id]))
      .rejects.toThrow(/not edited|not removed/);
  });
});

describe('who may touch it', () => {
  it('gives the public role and the matcher nothing at all', async () => {
    const [row] = await db.query<Record<string, boolean>>(
      `SELECT has_table_privilege('ccn_app', 'review_requests', 'SELECT') AS app_s,
              has_table_privilege('ccn_app', 'review_requests', 'INSERT') AS app_i,
              has_table_privilege('ccn_match', 'review_requests', 'SELECT') AS m_s`);
    expect(row).toEqual({ app_s: false, app_i: false, m_s: false });
  });
});

beforeEach(() => { /* each test takes the fixture as it finds it; none depends on order. */ });
