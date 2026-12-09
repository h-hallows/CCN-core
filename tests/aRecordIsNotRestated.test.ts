/**
 * Migration 0062. Four gates that were each correct about one thing and silent about the
 * statement that mattered.
 *
 * The sequences below are not hypotheses. Each one is a series of statements that every
 * existing trigger permits, ending in a state the schema's own comments say is forbidden.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';

let db: DbHandle;
let householdId: string;
let consentId: string;
let provider: { id: string; fullName: string; firstName: string };

beforeAll(async () => {
  db = await seededDb();
  const [h] = await db.query<{ id: string }>(
    `SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
  householdId = h!.id;
  const [c] = await db.query<{ id: string }>(
    `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
     VALUES ('household', $1, 'testimonial', now(), 'operator') RETURNING id`,
    [householdId]);
  consentId = c!.id;
  const [p] = await db.query<{ id: string; full_name: string }>(
    `SELECT id, full_name FROM providers
      WHERE deleted_at IS NULL AND length(split_part(full_name, ' ', 1)) >= 4
      ORDER BY created_at, id LIMIT 1`);
  provider = { id: p!.id, fullName: p!.full_name, firstName: p!.full_name.split(' ')[0]! };
});

describe('a review naming a nurse cannot be published by a legal sequence', () => {
  beforeEach(async () => {
    await db.query(`DELETE FROM testimonials WHERE household_id = $1`, [householdId]);
    await db.query(`UPDATE providers SET deleted_at = NULL WHERE id = $1`, [provider.id]);
  });

  it('refuses the body outright while the provider is on the roster', async () => {
    // The control: the gate 0051 built, working as designed on the statement it watches.
    await expect(db.query(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution)
       VALUES ($1, $2, $3, 'A daughter')`,
      [householdId, consentId, `${provider.firstName} was wonderful with my mother.`]),
    ).rejects.toThrow(/I13/);
  });

  it('refuses the publish flip, which used to run no gate at all', async () => {
    /*
     * THE SEQUENCE, in three statements, each of which every trigger permitted:
     *
     *  1. Soft-delete the provider. A plain UPDATE, and restoring is how this schema
     *     undoes an onboarding made in error.
     *  2. Insert the naming body. The gate reads `providers WHERE deleted_at IS NULL`,
     *     so there is no match and the row is written, unpublished.
     *  3. Flip `published` to true. Both gates were `UPDATE OF body, attribution`, and
     *     `published` is in neither column list.
     *
     * Which published a review naming a referred nurse — the live WordPress defect I18
     * was written from — without breaking a rule. The consent gate DOES fire on step 3,
     * which is why this was easy to miss: publishing was guarded for one rule and not
     * for the other two.
     */
    await db.query(`UPDATE providers SET deleted_at = now() WHERE id = $1`, [provider.id]);
    const [row] = await db.query<{ id: string }>(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution)
       VALUES ($1, $2, $3, 'A daughter') RETURNING id`,
      [householdId, consentId, `${provider.firstName} was wonderful with my mother.`]);
    expect(row, 'step 2 should still be permitted — the provider is not on the roster')
      .toBeDefined();

    await db.query(`UPDATE providers SET deleted_at = NULL WHERE id = $1`, [provider.id]);
    await expect(db.query(
      `UPDATE testimonials SET published = true WHERE id = $1`, [row!.id]),
    ).rejects.toThrow(/I13/);
  });

  it('and refuses the provider coming back while such a review is already published',
    async () => {
      /*
       * The other direction, because step 2 above is the statement nothing watched. If
       * the review is published first — permitted, since the provider is not there —
       * then onboarding or restoring her is what makes it name somebody.
       *
       * It REFUSES rather than unpublishing: which review to withdraw, or whether the
       * name is a coincidence, is a judgement for the operator.
       */
      await db.query(`UPDATE providers SET deleted_at = now() WHERE id = $1`, [provider.id]);
      await db.query(
        `INSERT INTO testimonials (household_id, consent_id, body, attribution, published)
         VALUES ($1, $2, $3, 'A daughter', true)`,
        [householdId, consentId, `${provider.firstName} was wonderful with my mother.`]);

      await expect(db.query(
        `UPDATE providers SET deleted_at = NULL WHERE id = $1`, [provider.id]),
      ).rejects.toThrow(/Published testimonial/);
    });

  it('leaves an unrelated provider update alone, so the roster still works', async () => {
    // The guard keys on arrival, a restore or a name change. Everything else must cost
    // nothing, or every edit on the roster screen starts reading every testimonial.
    await expect(db.query(
      `UPDATE providers SET max_travel_min = 35 WHERE id = $1`, [provider.id]),
    ).resolves.toBeDefined();
  });
});

describe('a household that has been removed is not asked for a review', () => {
  /*
   * ONE CASE PER TEST, because `review_requests` is append-only and the fixture
   * therefore cannot tidy up after itself — which is the table behaving correctly. A
   * second request against the same case would be refused by the 180-day rule instead,
   * and the test would pass for a reason that has nothing to do with the household
   * being removed.
   */
  let cases: { id: string; householdId: string }[] = [];
  let next = 0;
  const take = (): { id: string; householdId: string } => {
    const c = cases[next++];
    if (!c) throw new Error('the fixture ran out of askable cases');
    return c;
  };

  beforeAll(async () => {
    const rows = await db.query<{ id: string; household_id: string }>(
      `SELECT c.id, c.household_id FROM cases c
         JOIN referrals r ON r.case_id = c.id
         JOIN households h ON h.id = c.household_id
        WHERE c.deleted_at IS NULL AND h.deleted_at IS NULL
          AND r.referred_at < now() - interval '15 days'
          AND NOT EXISTS (SELECT 1 FROM review_requests rr WHERE rr.case_id = c.id)
        GROUP BY c.id, c.household_id, c.created_at
        ORDER BY c.created_at, c.id`);
    expect(rows.length, 'fewer than three askable cases in the seed; the fixture changed')
      .toBeGreaterThanOrEqual(3);
    cases = rows.map((r) => ({ id: r.id, householdId: r.household_id }));
  });

  async function ask(caseId: string): Promise<unknown> {
    return db.query(
      `INSERT INTO review_requests
         (case_id, requested_by, recipient_name, recipient_email, template_claim_id)
       VALUES ($1, 'operator', 'A daughter', 'a@example.com',
               'review.request-asks-about-the-registry')`,
      [caseId]);
  }

  it('is permitted while the household is on the registry', async () => {
    // The positive control. Both negatives below are about a refusal, and a fixture
    // that was never askable in the first place would satisfy them for the wrong reason.
    await expect(ask(take().id)).resolves.toBeDefined();
  });

  it('refuses when the household has been removed', async () => {
    /*
     * A family's son rings and asks to be taken off the registry. The operator
     * soft-deletes the household. The case keeps `status = 'ended'`, its referral is
     * still there, and nobody was ever asked — which is exactly the shape the screen
     * reads as ready. The row would then be append-only and uncorrectable.
     */
    const c = take();
    await db.query(`UPDATE households SET deleted_at = now() WHERE id = $1`,
      [c.householdId]);
    try {
      await expect(ask(c.id)).rejects.toThrow(/has been removed/);
    } finally {
      await db.query(`UPDATE households SET deleted_at = NULL WHERE id = $1`,
        [c.householdId]);
    }
  });

  it('refuses when the case has been removed', async () => {
    // Twice, once per table, because a one-sided check passes half the rule — and a
    // one-sided check is what the predicate would become if somebody simplified it.
    const c = take();
    await db.query(`UPDATE cases SET deleted_at = now() WHERE id = $1`, [c.id]);
    try {
      await expect(ask(c.id)).rejects.toThrow(/has been removed/);
    } finally {
      await db.query(`UPDATE cases SET deleted_at = NULL WHERE id = $1`, [c.id]);
    }
  });
});

describe('one live consent per subject and kind, so a withdrawal withdraws it', () => {
  let subjectId: string;

  beforeAll(async () => {
    const [h] = await db.query<{ id: string }>(
      `SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id
        OFFSET 1 LIMIT 1`);
    subjectId = h!.id;
  });

  async function grant(): Promise<unknown> {
    return db.query(
      `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
       VALUES ('household', $1, 'case_study', now(), 'operator')`, [subjectId]);
  }

  beforeEach(async () => {
    await db.query(
      `DELETE FROM consents WHERE subject_id = $1 AND kind = 'case_study'`, [subjectId]);
  });

  it('refuses a second live consent for the same subject and kind', async () => {
    /*
     * `grantConsent` is a read-modify-write: select for a live row, throw if found, else
     * insert. Two operators, or one double-submitting the form, both read nothing and
     * both insert. The withdrawal then revokes ONE row by id and
     * `household_shares_outcome_with_partner()` is an EXISTS over live rows — so it
     * keeps returning true, the partner portal keeps serving, and the audit log records
     * a withdrawal that had no effect.
     */
    await expect(grant()).resolves.toBeDefined();
    await expect(grant()).rejects.toThrow(/consents_one_live_per_subject_kind/);
  });

  it('permits a re-grant after a withdrawal, which is why the index is partial', async () => {
    /*
     * The half that makes the partial-ness load-bearing rather than incidental. The
     * history of granted-then-revoked consents has to stay — it is the evidence of what
     * the family agreed to and when — and a family may change its mind back.
     */
    await grant();
    await db.query(
      `UPDATE consents SET revoked_at = now()
        WHERE subject_id = $1 AND kind = 'case_study' AND revoked_at IS NULL`,
      [subjectId]);
    await expect(grant()).resolves.toBeDefined();

    const [n] = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM consents
        WHERE subject_id = $1 AND kind = 'case_study'`, [subjectId]);
    expect(n!.n, 'the revoked row was lost, so the record of what was agreed is gone')
      .toBe('2');
  });
});

describe('the § 1812.527 evidence is a record, so it is not edited', () => {
  it('refuses an edit to a delivery that was already recorded', async () => {
    /*
     * Written here rather than taken from the seed. The seed records no delivery, so a
     * `SELECT … LIMIT 1` would find nothing and the test would have to skip — which on
     * the § 1812.527 evidence is the one outcome worse than a failure.
     */
    const [sched] = await db.query<{ id: string }>(
      `INSERT INTO fee_schedules
         (version, max_fee_pct, payment_terms, body, posted_at, effective_from)
       VALUES (
         (SELECT coalesce(max(version), 0) + 1 FROM fee_schedules),
         10, 'Due on receipt', 'A fixture schedule.', now(),
         (now() AT TIME ZONE 'America/Los_Angeles')::date + 8)
       RETURNING id`);
    expect(sched, 'the fixture schedule was not posted').toBeDefined();
    const [prov] = await db.query<{ id: string }>(
      `SELECT id FROM providers WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
    const [row] = await db.query<{ id: string }>(
      `INSERT INTO fee_schedule_deliveries
         (provider_id, schedule_id, delivered_at, delivered_by, before_interview)
       VALUES ($1, $2, now(), 'operator', false)
       ON CONFLICT (provider_id, schedule_id) DO NOTHING
       RETURNING id`, [prov!.id, sched!.id]);
    expect(row, 'the delivery was not recorded, so there is nothing to try to edit')
      .toBeDefined();
    await expect(db.query(
      `UPDATE fee_schedule_deliveries SET before_interview = true WHERE id = $1`,
      [row!.id])).rejects.toThrow(/not edited and not removed/);
    await expect(db.query(
      `DELETE FROM fee_schedule_deliveries WHERE id = $1`, [row!.id]),
    ).rejects.toThrow(/not edited and not removed/);
  });

  it('refuses an edit to a service failure, in its own words', async () => {
    /*
     * ITS OWN WORDS, and the first draft of 0062 got this wrong: both triggers pointed
     * at `assert_delivery_is_a_record()`, so an operator editing a missed shift was told
     * about fee schedules and § 1812.527. A refusal that names the wrong record sends
     * the reader to the wrong screen, which is worse than a terse one.
     */
    const [kase] = await db.query<{ id: string }>(
      `SELECT id FROM cases WHERE deleted_at IS NULL LIMIT 1`);
    await db.query(
      `INSERT INTO service_failures (case_id, kind, on_date, note)
       VALUES ($1, 'missed_shift', (now() AT TIME ZONE 'America/Los_Angeles')::date,
               'T62 fixture')`, [kase!.id]);
    await expect(db.query(
      `UPDATE service_failures SET on_date = '2024-01-15' WHERE case_id = $1`,
      [kase!.id])).rejects.toThrow(/denominator of the capacity measure/);
    await expect(db.query(
      `DELETE FROM service_failures WHERE case_id = $1`, [kase!.id]),
    ).rejects.toThrow(/fact about a day/);
  });

  it('and neither application role holds the privilege to try', async () => {
    for (const table of ['fee_schedule_deliveries', 'service_failures']) {
      for (const role of ['ccn_app', 'ccn_console']) {
        const [p] = await db.query<{ u: boolean }>(
          `SELECT has_table_privilege($2, $1, 'UPDATE') AS u`, [table, role]);
        expect(p!.u, `${role} holds UPDATE on ${table}`).toBe(false);
      }
    }
  });
});
