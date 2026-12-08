/**
 * T59 — the referring professional's continuing relationship, and what a colleague sees.
 *
 * THE TEST THAT COMES FIRST IS THE ONE SAYING THE FIELD GRANTS NOTHING. A care manager
 * who tells us they are still the family's care manager in March has told us a useful
 * fact about March. The one way this feature turns into a disclosure problem is by
 * somebody later reading that fact as consent — "they are the family's agent, so of
 * course they may be told" — and § 4.3 is that a partner sees an outcome within the
 * limits of HOUSEHOLD consent, which is a decision only the household makes.
 *
 * So `partner_referrals()` must not consult the field, and that is asserted twice: once
 * behaviourally over every value the vocabulary permits, and once against the function's
 * own definition in the catalogue. The second is the one that survives somebody adding a
 * branch, because a behavioural sweep only proves the values that exist today.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { asClaims, seededDb } from '../src/testing/db';
import {
  CONTINUITY_LABEL, CONTINUITY_ROLES, continuesAfterPlacement, isContinuityRole,
} from '../src/domain/continuity';

let db: DbHandle;

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const [row] = await db.query<T>(sql, params);
  if (!row) throw new Error(`fixture query returned no rows: ${sql}`);
  return row;
}

beforeAll(async () => {
  db = await seededDb();
});

describe('the continuity vocabulary', () => {
  it('labels every value with something a human chose', () => {
    const labels = CONTINUITY_ROLES.map((role) => {
      const label = CONTINUITY_LABEL[role];
      expect(label, role).toBeTruthy();
      // The failure this catches is the lazy one: a key humanised by a helper and
      // shipped as copy. An option somebody has to pick needs words somebody wrote.
      expect(label, role).not.toMatch(/_/);
      expect(label.length, `${role} is longer than an option label`).toBeLessThan(48);
      return label;
    });
    expect(new Set(labels).size, 'two values share a label').toBe(labels.length);
  });

  it('refuses anything that is not one of them', () => {
    expect(isContinuityRole('ongoing_engagement')).toBe(true);
    // The near-misses: a hyphen instead of an underscore, and the ROLE enum's value,
    // which is a different question with a similar-looking answer.
    expect(isContinuityRole('ongoing-engagement')).toBe(false);
    expect(isContinuityRole('care_manager')).toBe(false);
    expect(isContinuityRole(undefined)).toBe(false);
  });

  it('counts exactly the two that are still there afterwards', () => {
    const staying = CONTINUITY_ROLES.filter(continuesAfterPlacement);
    expect(staying).toEqual(['ongoing_engagement', 'through_placement']);
    // `not_settled` is false on purpose: withholding a sentence beats addressing
    // somebody as though they had committed to staying.
    expect(continuesAfterPlacement('not_settled')).toBe(false);
  });

  /**
   * The constraint and the list are one rule in two languages, the same way
   * `required_credentials()` mirrors `REQUIRED`. Read out of the catalogue rather than
   * out of the migration file, because the file is what was written and the catalogue is
   * what is running.
   */
  it('is the same list in SQL as in TypeScript', async () => {
    const row = await one<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conname = 'referrer_continuity_is_in_the_vocabulary'`);
    /*
     * From `ARRAY[` onwards, and both halves of that are findings. `referrer ?
     * 'continuity'` is in this definition too, and the first version of this read the
     * key itself as a sixth permitted value — which would have gone on passing while the
     * lists diverged by one. And Postgres rewrites `IN (…)` to `= ANY (ARRAY[…])` before
     * storing it, so a test that looks for what the migration wrote finds nothing and
     * compares an empty list.
     */
    const list = row.def.slice(row.def.indexOf('ARRAY['));
    const inSql = [...list.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]!).sort();
    expect([...new Set(inSql)]).toEqual([...CONTINUITY_ROLES].sort());
  });
});

describe('what the database will accept in referrer.continuity', () => {
  const insert = (continuity: string | null) => db.query(
    `INSERT INTO inquiries (name, phone, area, urgency, referrer)
     VALUES ('T59 Fixture', '310', 'brentwood', 'routine', $1::jsonb)`,
    [JSON.stringify(continuity === null
      ? { patientInitials: 'T.9' }
      : { patientInitials: 'T.9', continuity })],
  );

  it('takes every value the vocabulary permits', async () => {
    for (const role of CONTINUITY_ROLES) {
      await expect(insert(role), role).resolves.toBeDefined();
    }
  });

  it('takes a referral that does not answer the question at all', async () => {
    // Every row that existed before this migration, and `/api/inquiry`, which is a
    // family rather than a professional and is never asked.
    await expect(insert(null)).resolves.toBeDefined();
  });

  it('refuses a value nobody chose from the list', async () => {
    await expect(insert('their_care_manager')).rejects
      .toThrow(/referrer_continuity_is_in_the_vocabulary/);
    await expect(insert('')).rejects
      .toThrow(/referrer_continuity_is_in_the_vocabulary/);
  });
});

/**
 * The gate. § 4.3, I12, and § 1812.531 read together.
 */
describe('what a signed-in colleague may see of the roster', () => {
  const AREA = 'brentwood';
  let partnerId: string;
  let partnerUserId: string;
  let referable: string;
  let lapsed: string;
  let paused: string;

  const partner = () => ({
    ccn_role: 'partner', ccn_user_id: partnerUserId, ccn_partner_id: partnerId,
  });

  async function provider(name: string, status: string): Promise<string> {
    return (await one<{ id: string }>(
      `INSERT INTO providers (full_name, type, status, areas, transports)
       VALUES ($1, 'companion', $2, ARRAY[$3]::text[], false) RETURNING id`,
      [name, status, AREA])).id;
  }

  /**
   * Everything `required_credentials('companion', false)` asks for, current today.
   *
   * California's today, not the server's — `tests/sqlClock.test.ts` gates the fixtures
   * as well as the migrations, and it is right to: `current_date` on a managed Postgres
   * is UTC, which from late afternoon Pacific is already tomorrow.
   */
  async function credential(providerId: string, type: string): Promise<void> {
    await db.query(
      `INSERT INTO credentials
         (provider_id, type, verified_on, verified_by, verification_source, expires_on)
       VALUES ($1, $2, (now() AT TIME ZONE 'America/Los_Angeles')::date, 'test', 'test',
               (now() AT TIME ZONE 'America/Los_Angeles')::date + 365)`,
      [providerId, type]);
  }

  beforeAll(async () => {
    partnerId = (await one<{ id: string }>(
      `INSERT INTO referral_partners (name, org, role)
       VALUES ('T59 Care Manager', 'An ALCA practice', 'care_manager') RETURNING id`)).id;
    partnerUserId = (await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('t59-partner@example.com', 'T59 partner', 'partner') RETURNING id`)).id;
    await db.query(`INSERT INTO partner_users (user_id, partner_id) VALUES ($1,$2)`,
      [partnerUserId, partnerId]);

    referable = await provider('T59 Referable', 'active');
    await credential(referable, 'live_scan');
    await credential(referable, 'tb_clearance');

    // On the roster, active, and with nothing on file. I12 says this person may not be
    // put in front of a household, so they are not depth either.
    lapsed = await provider('T59 Lapsed', 'active');

    paused = await provider('T59 Paused', 'do_not_refer');
    await credential(paused, 'live_scan');
    await credential(paused, 'tb_clearance');
  });

  async function countFor(area: string, type: string): Promise<number> {
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query<{ people: number }>(
        `SELECT people FROM partner_availability()
          WHERE area = $1 AND provider_type = $2`, [area, type]));
    return rows[0]?.people ?? 0;
  }

  it('counts somebody who could be referred today', async () => {
    expect(await countFor(AREA, 'companion')).toBeGreaterThanOrEqual(1);
  });

  it('does not count a lapsed clearance as depth', async () => {
    // The whole figure, recomputed with the lapsed provider made referable, must move
    // by exactly one — which is what makes the exclusion a real one rather than a
    // coincidence of the seed.
    const before = await countFor(AREA, 'companion');
    await credential(lapsed, 'live_scan');
    await credential(lapsed, 'tb_clearance');
    expect(await countFor(AREA, 'companion')).toBe(before + 1);
    await db.query(`DELETE FROM credentials WHERE provider_id = $1`, [lapsed]);
    expect(await countFor(AREA, 'companion')).toBe(before);
  });

  it('does not count somebody marked do-not-refer', async () => {
    const before = await countFor(AREA, 'companion');
    await db.query(`UPDATE providers SET status = 'active' WHERE id = $1`, [paused]);
    expect(await countFor(AREA, 'companion')).toBe(before + 1);
    await db.query(`UPDATE providers SET status = 'do_not_refer' WHERE id = $1`, [paused]);
    expect(await countFor(AREA, 'companion')).toBe(before);
  });

  it('does not count somebody who has been removed', async () => {
    const before = await countFor(AREA, 'companion');
    await db.query(`UPDATE providers SET deleted_at = now() WHERE id = $1`, [referable]);
    expect(await countFor(AREA, 'companion')).toBe(before - 1);
    await db.query(`UPDATE providers SET deleted_at = NULL WHERE id = $1`, [referable]);
  });

  it('tells a household and a provider nothing through the same function', async () => {
    for (const claims of [
      { ccn_role: 'household', ccn_user_id: partnerUserId },
      { ccn_role: 'provider', ccn_user_id: partnerUserId },
    ]) {
      const rows = await asClaims(db, claims, (tx) =>
        tx.query(`SELECT * FROM partner_availability()`));
      expect(rows, `${claims.ccn_role} can read the roster depth`).toEqual([]);
    }
  });

  it('tells a partner with no partner id nothing', async () => {
    const rows = await asClaims(db, { ccn_role: 'partner' }, (tx) =>
      tx.query(`SELECT * FROM partner_availability()`));
    expect(rows).toEqual([]);
  });

  /**
   * I5. The rate is the provider's, negotiated with the household, and an average in a
   * professional's hand is an expectation set by the registry.
   *
   * Asserted against the function's declared return type rather than against a row,
   * because a column added and left null would pass a row check.
   */
  it('returns no rate, in any form', async () => {
    const row = await one<{ args: string }>(
      `SELECT pg_get_function_result(p.oid) AS args
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proname = 'partner_availability' AND n.nspname = 'public'`);
    expect(row.args).not.toMatch(/rate|numeric|money|hourly|price|cost/i);
    // And one numeric column only, which is the head count.
    expect([...row.args.matchAll(/\binteger\b/g)]).toHaveLength(1);
  });

  it('is SECURITY DEFINER with a fixed search_path, which is what makes it safe', async () => {
    const row = await one<{ prosecdef: boolean; config: string[] | null }>(
      `SELECT p.prosecdef, p.proconfig AS config
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proname = 'partner_availability' AND n.nspname = 'public'`);
    expect(row.prosecdef).toBe(true);
    expect(String(row.config ?? '')).toContain('search_path');
  });

  it('names nobody', async () => {
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query(`SELECT * FROM partner_availability()`));
    const serialised = JSON.stringify(rows).toLowerCase();
    for (const leak of ['t59 referable', 'full_name', 'phone', 'email', 'bio']) {
      expect(serialised, `the roster depth leaks "${leak}"`).not.toContain(leak);
    }
  });
});

/**
 * The field is a fact, not a key.
 */
describe('what a professional says about their own involvement grants nothing', () => {
  let partnerId: string;
  let partnerUserId: string;
  let householdId: string;
  let inquiryId: string;

  const partner = () => ({
    ccn_role: 'partner', ccn_user_id: partnerUserId, ccn_partner_id: partnerId,
  });

  beforeAll(async () => {
    partnerId = (await one<{ id: string }>(
      `INSERT INTO referral_partners (name, org, role)
       VALUES ('T59 Agent', 'An ALCA practice', 'care_manager') RETURNING id`)).id;
    partnerUserId = (await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('t59-agent@example.com', 'T59 agent', 'partner') RETURNING id`)).id;
    await db.query(`INSERT INTO partner_users (user_id, partner_id) VALUES ($1,$2)`,
      [partnerUserId, partnerId]);

    // A converted family with NO outcome consent, which is the state where the
    // temptation to read continuity as authority would bite.
    householdId = (await one<{ id: string }>(
      `SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`)).id;
    await db.query(`UPDATE households SET partner_id = $2 WHERE id = $1`,
      [householdId, partnerId]);
    await db.query(
      `UPDATE consents SET revoked_at = now()
        WHERE subject_type = 'household' AND subject_id = $1
          AND kind = 'partner_outcome' AND revoked_at IS NULL`, [householdId]);
    inquiryId = (await one<{ id: string }>(
      `INSERT INTO inquiries (name, phone, area, urgency, partner_id, household_id, referrer)
       VALUES ('A Daughter', '310', 'brentwood', 'routine', $1, $2,
               '{"patientInitials":"T.9","continuity":"single_referral"}'::jsonb)
       RETURNING id`, [partnerId, householdId])).id;
  });

  it('returns the identical projection whatever they answered', async () => {
    const seen: string[] = [];
    for (const role of CONTINUITY_ROLES) {
      await db.query(
        `UPDATE inquiries SET referrer = jsonb_set(referrer, '{continuity}', to_jsonb($2::text))
          WHERE id = $1`, [inquiryId, role]);
      const rows = await asClaims(db, partner(), (tx) =>
        tx.query<Record<string, unknown>>(
          `SELECT * FROM partner_referrals() WHERE inquiry_id = $1`, [inquiryId]));
      expect(rows, role).toHaveLength(1);
      expect(rows[0]!.outcome, `${role} was told the outcome`).toBeNull();
      seen.push(JSON.stringify(rows[0]));
    }
    expect(new Set(seen).size, 'the projection changed with the answer').toBe(1);
  });

  it('is not consulted by the projection at all', async () => {
    /*
     * The assertion that survives a sixth value being added. A sweep over the
     * vocabulary proves today's list; the function's own text proves the rule.
     */
    const row = await one<{ def: string }>(
      `SELECT pg_get_functiondef(p.oid) AS def
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proname = 'partner_referrals' AND n.nspname = 'public'`);
    expect(row.def).not.toMatch(/continuity/i);
    // What it does consult, so a rewrite that drops the gate fails here too.
    expect(row.def).toContain('household_shares_outcome_with_partner');
  });
});
