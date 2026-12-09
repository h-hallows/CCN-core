/**
 * The § 4 role matrix, and the § 10 acceptance tests that depend on it.
 *
 * These only mean anything because migration 0003 FORCEs row-level security. Postgres
 * exempts a table's owner from its own policies, and on a managed Postgres the role you
 * are handed usually owns everything — so without FORCE the whole matrix would be
 * present, inert, and every assertion below would pass for the wrong reason.
 *
 * That turned out to be the live state of the deployment rather than a hypothetical, and
 * INVARIANTS.md I16 is where it is written down: the connecting role holds
 * `rolbypassrls`, so FORCE did nothing for it. This file asserts which roles are exempt
 * so the day that changes, the test saying so goes red.
 *
 * It is also on the statutory lint's exemption list (`src/lint/forbidden.mjs`), because
 * the I7 assertion below has to insert the literal `performance_review` in order to prove
 * the CHECK refuses it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle, Tx } from '../src/db/client';
import { operatorClaims, withRole } from '../src/db/withRole';
import {
  asClaims, expectDenied, expectRejection, insertReferral, providerIdByName, seededDb,
} from '../src/testing/db';

let db: DbHandle;
let householdId: string;
let otherHouseholdId: string;
let caseId: string;
let providerId: string;
let providerUserId: string;
let userId: string;
let shortlistId: string;
let disclosureId: string;
let timelineId: string;

/** First row, or a clear failure. `noUncheckedIndexedAccess` makes [0] possibly undefined. */
async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const [row] = await db.query<T>(sql, params);
  if (!row) throw new Error(`fixture query returned no rows: ${sql}`);
  return row;
}

beforeAll(async () => {
  db = await seededDb();

  const kase = await one<{ id: string; household_id: string }>(
    `SELECT id, household_id FROM cases WHERE status = 'active' ORDER BY created_at LIMIT 1`);
  caseId = kase.id;
  householdId = kase.household_id;

  otherHouseholdId = (await one<{ id: string }>(
    `SELECT id FROM households WHERE id <> $1 LIMIT 1`, [householdId])).id;
  providerId = (await one<{ id: string }>(
    `SELECT id FROM providers WHERE full_name = 'Imelda Santoyo'`)).id;
  providerUserId = (await one<{ id: string }>(
    `INSERT INTO users (email, display_name, role)
     VALUES ('rls-provider@example.com', 'RLS provider', 'provider')
     ON CONFLICT (email) DO UPDATE SET role = 'provider' RETURNING id`)).id;
  await db.query(
    `INSERT INTO provider_users (user_id, provider_id) VALUES ($1,$2)
     ON CONFLICT DO NOTHING`, [providerUserId, providerId]);
  disclosureId = (await one<{ id: string }>(`SELECT id FROM disclosures LIMIT 1`)).id;
  timelineId = (await one<{ id: string }>(`SELECT id FROM timeline_entries LIMIT 1`)).id;

  userId = (await one<{ id: string }>(
    `INSERT INTO users (email, display_name, role)
     VALUES ('member@example.com', 'Household member', 'household') RETURNING id`)).id;
  await db.query(
    `INSERT INTO household_users (user_id, household_id) VALUES ($1, $2)`,
    [userId, householdId]);

  shortlistId = (await one<{ id: string }>(
    `INSERT INTO published_shortlists (case_id, published_by) VALUES ($1, 'operator')
     RETURNING id`, [caseId])).id;
  await db.query(
    `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
     VALUES ($1, $2, 1)`, [shortlistId, providerId]);
});

const household = () => ({ ccn_role: 'household', ccn_household_id: householdId, ccn_user_id: userId });
/*
 * A provider claim now has to name a user who is actually linked to that provider.
 * Migration 0014 cross-checks the claims against the membership tables, so a claim
 * asserting a provider id with no `provider_users` row resolves to NULL — which is
 * the point: the four claims used to be independent assertions nobody checked. The
 * applications have always built them from these rows, so this fixture is what
 * production looks like; it simply was not what the test looked like.
 */
const provider = () => ({
  ccn_role: 'provider', ccn_user_id: providerUserId, ccn_provider_id: providerId,
});

describe('§ 10 — a household request is not a referral', () => {
  it('household role: INSERT INTO referrals is denied', async () => {
    /*
     * Refused by 0028's trigger, not by a policy, and the distinction is the point.
     * `expectDenied` used to catch any throw, so this read as the § 4 matrix holding.
     * What actually happens is that the household cannot READ the disclosure it cites,
     * so `assert_disclosure_matches_referral` fails closed on it — which is a refusal,
     * and a stronger one, but not the one the test's name implies.
     *
     * Both are asserted: the trigger's message, and separately that no row landed.
     */
    /*
     * A CONSISTENT TRIPLE, so the policy is what refuses this.
     *
     * The first version passed `caseId`, `providerId` and `disclosureId` from three
     * independent fixture reads, and 0028 refused it for naming a disclosure recorded
     * for a different provider. A refusal, and a correct one — but not the one this
     * test is about, and the kind `expectDenied` used to hide.
     *
     * So the row is built from one disclosure: its own case, its own provider. Then
     * every trigger is satisfied and the only thing left to say no is the absence of a
     * household insert policy on `referrals`, which is § 10 and is the subject here.
     */
    const consistent = await one<{ case_id: string; provider_id: string; id: string }>(
      // And on THIS household's case, so the household can read the disclosure it
      // cites. Scoped to any case at all and 0028 refused it for being unreadable —
      // fail-closed working, and still not the refusal § 10 is about.
      `SELECT d.id, d.case_id, d.for_provider_id AS provider_id
         FROM disclosures d JOIN cases c ON c.id = d.case_id
        WHERE d.for_provider_id IS NOT NULL AND c.household_id = $1
        LIMIT 1`, [householdId]);
    await expectDenied(() => asClaims(db, household(), (tx) => tx.query(
      `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by)
       VALUES ($1, $2, $3, 'household')`,
      [consistent.case_id, consistent.provider_id, consistent.id])));
    const [mine] = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM referrals WHERE referred_by = 'household'`);
    expect(mine!.n, 'a household wrote a referral').toBe('0');
  });

  it('household role: INSERT INTO disclosures is denied', async () => {
    await expectDenied(() => asClaims(db, household(), (tx) =>
      // Explicit VALUES, not INSERT..SELECT: a select the policy filters to nothing
      // would insert nothing and succeed, passing this test for the wrong reason.
      tx.query(
        // for_provider_id supplied for the reason invariants.test.ts gives: 0027's
        // BEFORE INSERT trigger runs before the WITH CHECK policy, so an insert
        // missing it would be refused by the trigger and this test would read a
        // derivation failure as an RLS denial.
        `INSERT INTO disclosures (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on, for_provider_id)
         VALUES ($1, $2, 'me', 'me', 'phone', (now() AT TIME ZONE 'America/Los_Angeles')::date, $3)`,
        [caseId, timelineId, providerId],
      )));
  });

  it('household role: may record a request against its own bench', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by)
         VALUES ($1, $2, $3) RETURNING id`,
        [shortlistId, providerId, userId],
      ));
    expect(rows).toHaveLength(1);
  });

  it('and that request creates no referral', async () => {
    // 0019 allows one OPEN request per provider per bench, so the one the previous
    // test made is answered first — which is also the real sequence: a family asks
    // again after the operator has closed the last one.
    await db.query(
      `UPDATE shortlist_requests SET status = 'withdrawn', resolved_at = now()
        WHERE shortlist_id = $1 AND provider_id = $2 AND status = 'pending'`,
      [shortlistId, providerId]);

    const before = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM referrals`);
    await asClaims(db, household(), (tx) =>
      tx.query(
        `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by)
         VALUES ($1, $2, $3)`, [shortlistId, providerId, userId]));
    const after = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM referrals`);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('household role: cannot forge a request that claims to be referred', async () => {
    await expectDenied(() => asClaims(db, household(), (tx) =>
      tx.query(
        `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by, status)
         VALUES ($1, $2, $3, 'referred')`, [shortlistId, providerId, userId])));
  });

  it('cannot ask twice about the same person while the first is unanswered', async () => {
    /*
     * 0019. `lib/request.ts` reads for an existing pending row and answers "you have
     * already asked us", which is check-then-write: nothing stops a second insert
     * between the read and the write, and a double-tap on a phone does it. The queue
     * then shows the same family asking about the same nurse twice, which reads as two
     * people wanting two different things.
     */
    await db.query(
      `UPDATE shortlist_requests SET status = 'withdrawn', resolved_at = now()
        WHERE shortlist_id = $1 AND provider_id = $2 AND status = 'pending'`,
      [shortlistId, providerId]);

    await asClaims(db, household(), (tx) => tx.query(
      `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by)
       VALUES ($1, $2, $3)`, [shortlistId, providerId, userId]));

    await expectRejection(
      () => asClaims(db, household(), (tx) => tx.query(
        `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by)
         VALUES ($1, $2, $3)`, [shortlistId, providerId, userId])),
      /shortlist_requests_one_open_per_provider|duplicate key/i,
    );
  });

  it('one case shows one live bench, whatever the application does', async () => {
    /*
     * 0019. `publishBench` withdraws the live bench and inserts the new one in a
     * transaction, but the UPDATE can only lock rows that exist — nothing stops a
     * concurrent INSERT. Two live benches render on the family's own screen as two
     * short lists with nothing to say which is current, and somebody asks about a
     * provider the operator deliberately took away.
     *
     * A case of its own, because withdrawing this file's shared fixture bench would
     * change what every test after this one sees.
     */
    const [kase] = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c
        WHERE c.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM published_shortlists p WHERE p.case_id = c.id)
        ORDER BY c.id LIMIT 1`);
    expect(kase).toBeTruthy();

    await db.query(
      `INSERT INTO published_shortlists (case_id, published_by) VALUES ($1, 'operator')`,
      [kase!.id]);

    await expectRejection(
      () => db.query(
        `INSERT INTO published_shortlists (case_id, published_by) VALUES ($1, 'operator')`,
        [kase!.id]),
      /published_shortlists_one_live_per_case|duplicate key/i,
    );

    // Withdrawn benches are ordinary history and do not collide.
    await db.query(
      `UPDATE published_shortlists SET withdrawn_at = now() WHERE case_id = $1`,
      [kase!.id]);
    await db.query(
      `INSERT INTO published_shortlists (case_id, published_by) VALUES ($1, 'operator')`,
      [kase!.id]);
  });
});

describe('§ 10 — a household sees only its own case', () => {
  it('SELECT from another case\'s shortlist returns zero rows', async () => {
    const rows = await asClaims(
      db, { ccn_role: 'household', ccn_household_id: otherHouseholdId, ccn_user_id: userId },
      (tx) => tx.query(`SELECT id FROM published_shortlists WHERE id = $1`, [shortlistId]),
    );
    expect(rows).toEqual([]);
  });

  it('sees its own shortlist', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query(`SELECT id FROM published_shortlists WHERE id = $1`, [shortlistId]));
    expect(rows).toHaveLength(1);
  });

  it('sees only providers it is engaged with, not the whole roster', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM providers`));
    const visible = rows.map((r) => r.id);

    expect(visible, 'the provider on this bench should be visible').toContain(providerId);

    const all = await one<{ n: string }>(`SELECT count(*)::text AS n FROM providers`);
    expect(visible.length).toBeLessThan(Number(all.n));

    // Was `toEqual([providerId])`, an exact list that migration 0007 widened: a
    // household can now also see a provider referred to one of its cases, named on one
    // as primary or alternate, covering a gap, or asked about on a bench since
    // withdrawn. The seed's own case has a primary and two alternates, so the exact
    // list was always going to be brittle.
    //
    // The replacement asserts the thing that actually matters, and more strictly than
    // a count would: every provider visible to this household has a real relationship
    // with it. Written as its own query rather than by calling the policy's helper, so
    // a predicate that forgot to scope by household would still fail here.
    const related = await db.query<{ id: string }>(
      `SELECT p.id FROM providers p
        WHERE EXISTS (SELECT 1 FROM published_shortlist_items i
                        JOIN published_shortlists s ON s.id = i.shortlist_id
                        JOIN cases c ON c.id = s.case_id
                       WHERE i.provider_id = p.id AND c.household_id = $1)
           OR EXISTS (SELECT 1 FROM referrals r JOIN cases c ON c.id = r.case_id
                       WHERE r.provider_id = p.id AND c.household_id = $1)
           OR EXISTS (SELECT 1 FROM cases c
                       WHERE c.household_id = $1
                         AND (c.primary_provider_id = p.id
                              OR p.id = ANY(c.alternate_provider_ids)))
           OR EXISTS (SELECT 1 FROM coverage_gaps g JOIN cases c ON c.id = g.case_id
                       WHERE g.resolved_provider_id = p.id AND c.household_id = $1)
           OR EXISTS (SELECT 1 FROM shortlist_requests sr
                        JOIN published_shortlists s ON s.id = sr.shortlist_id
                        JOIN cases c ON c.id = s.case_id
                       WHERE sr.provider_id = p.id AND c.household_id = $1)`,
      [householdId]);
    const allowed = new Set(related.map((r) => r.id));
    for (const id of visible) {
      expect(allowed.has(id), `provider ${id} is visible with no relationship`).toBe(true);
    }
  });

  it('a withdrawn shortlist disappears', async () => {
    await db.query(`UPDATE published_shortlists SET withdrawn_at = now() WHERE id = $1`, [shortlistId]);
    const rows = await asClaims(db, household(), (tx) =>
      tx.query(`SELECT id FROM published_shortlists WHERE id = $1`, [shortlistId]));
    expect(rows).toEqual([]);
    await db.query(`UPDATE published_shortlists SET withdrawn_at = NULL WHERE id = $1`, [shortlistId]);
  });
});

describe('§ 10 — a provider uploads, the operator verifies', () => {
  it('provider role: INSERT INTO credentials is denied', async () => {
    /*
     * This test used to assert the opposite — that the insert SUCCEEDS — under a
     * describe block named "a provider uploads, the operator verifies". The intent was
     * right and the assertion inverted it, which is how migration 0003's
     * `credentials_provider_insert` policy survived review.
     *
     * It mattered because `eligibility()` counts the presence of a row of the required
     * type as that requirement being met. A provider could therefore insert their own
     * Live Scan and move onto a household's shortlist with no background check — I12
     * broken by the role it most exists to constrain. Migration 0008 drops the policy;
     * uploads go to `credential_submissions`, which nothing computes eligibility from.
     */
    await expectDenied(() => asClaims(db, provider(), (tx) =>
      tx.query(
        `INSERT INTO credentials (provider_id, type, verified_on, verified_by, verification_source)
         VALUES ($1, 'immunization', (now() AT TIME ZONE 'America/Los_Angeles')::date, 'provider', 'uploaded document')`,
        [providerId])));
  });

  it('provider role: hands the same thing in as a submission instead', async () => {
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO credential_submissions (provider_id, type, note)
         VALUES ($1, 'immunization', 'uploaded document') RETURNING id`, [providerId]));
    expect(rows).toHaveLength(1);
  });

  it('provider role: UPDATE credentials SET expires_on changes nothing', async () => {
    // There is no UPDATE policy for a provider, and an UPDATE that matches no row is
    // not an error — it reports zero rows. So the assertion is that the expiry is
    // untouched, not that the statement threw.
    const before = await db.query<{ id: string; expires_on: string | null }>(
      `SELECT id, expires_on::text FROM credentials WHERE provider_id = $1 ORDER BY type`,
      [providerId]);

    await asClaims(db, provider(), (tx) =>
      tx.query(`UPDATE credentials SET expires_on = (now() AT TIME ZONE 'America/Los_Angeles')::date + 3650 WHERE provider_id = $1`,
        [providerId]));

    const after = await db.query<{ id: string; expires_on: string | null }>(
      `SELECT id, expires_on::text FROM credentials WHERE provider_id = $1 ORDER BY type`,
      [providerId]);
    expect(after).toEqual(before);
  });

  it('provider role: cannot submit on behalf of somebody else', async () => {
    const other = await one<{ id: string }>(
      `SELECT id FROM providers WHERE id <> $1 LIMIT 1`, [providerId]);
    await expectDenied(() => asClaims(db, provider(), (tx) =>
      tx.query(
        `INSERT INTO credential_submissions (provider_id, type) VALUES ($1, 'other')`,
        [other.id])));
  });
});

describe('§ 6.4 — the column rules row-level security cannot express', () => {
  it('a provider may state their own rate and availability', async () => {
    await asClaims(db, provider(), (tx) =>
      tx.query(
        `UPDATE providers SET rate_hourly = 80, availability = ARRAY['Mon:AM'] WHERE id = $1`,
        [providerId]));
    const [row] = await db.query<{ rate_hourly: string }>(
      `SELECT rate_hourly FROM providers WHERE id = $1`, [providerId]);
    expect(Number(row!.rate_hourly)).toBe(80);
  });

  it('a provider cannot change their own referral status — that is the registry\'s lever', async () => {
    /*
  * The COLUMN GUARD refuses this, not a policy — which is what this describe block's
  * title says and what `expectDenied` could not distinguish. Row-level security decides
  * rows; "this role may change these columns and no others" is a trigger, and naming it
  * is the difference between asserting the control and asserting that something threw.
  */
    await expectRejection(() => asClaims(db, provider(), (tx) =>
      // A value that differs from the current one: the guard compares old against new,
      // so setting a field to what it already holds is correctly a no-op.
      tx.query(`UPDATE providers SET status = 'do_not_refer' WHERE id = $1`, [providerId])),
      /a referred provider may change their stated rate/i);
  });

  it('a provider cannot widen their own service area', async () => {
    await expectRejection(() => asClaims(db, provider(), (tx) =>
      tx.query(`UPDATE providers SET areas = ARRAY['Everywhere'] WHERE id = $1`, [providerId])),
      /a referred provider may change their stated rate/i);
  });

  it('a household may edit the profile that travels to a substitute', async () => {
    await asClaims(db, household(), (tx) =>
      tx.query(`UPDATE cases SET household_profile = 'Side door, not the front.' WHERE id = $1`,
        [caseId]));
    const [row] = await db.query<{ household_profile: string }>(
      `SELECT household_profile FROM cases WHERE id = $1`, [caseId]);
    expect(row!.household_profile).toBe('Side door, not the front.');
  });

  it('a household cannot rewrite the terms, or the needs profile it stated at intake', async () => {
    // `cases_household_update_guard` (0013), again a trigger rather than a policy: the
    // household DOES have UPDATE on its own case, for one column.
    await expectRejection(() => asClaims(db, household(), (tx) =>
      tx.query(`UPDATE cases SET fee_pct = 0 WHERE id = $1`, [caseId])),
      /may edit its household profile and nothing else/i);
    await expectRejection(() => asClaims(db, household(), (tx) =>
      tx.query(`UPDATE cases SET needs_profile = 'rewritten' WHERE id = $1`, [caseId])),
      /may edit its household profile and nothing else/i);
  });
});

describe('the default is nothing', () => {
  it('a connection carrying no claim sees no rows at all', async () => {
    for (const table of ['providers', 'households', 'cases', 'referrals', 'audit_log']) {
      const rows = await asClaims(db, null, (tx) => tx.query(`SELECT 1 FROM ${table} LIMIT 1`));
      expect(rows, `${table} leaked to an unidentified connection`).toEqual([]);
    }
  });

  it('a partner may hand us a referral and read nothing back', async () => {
    // No RETURNING: that reads the row back, which needs a SELECT policy a partner
    // does not have and should not have. The public intake code does not use it either.
    await asClaims(db, { ccn_role: 'partner' }, (tx) =>
      tx.query(`INSERT INTO inquiries (name, phone) VALUES ('Partner referral', '555')`));
    const count = await one<{ n: string }>(
      `SELECT count(*)::text AS n FROM inquiries WHERE name = 'Partner referral'`);
    expect(Number(count.n)).toBe(1);

    const read = await asClaims(db, { ccn_role: 'partner' }, (tx) =>
      tx.query(`SELECT id FROM inquiries`));
    expect(read).toEqual([]);
  });
});

/**
 * Migration 0006 — the two reads the client portal needs. Web build spec § 4.1, W7.
 *
 * Both tables were operator-only. The policies added here are SELECT and nothing else:
 * a household may see the gaps in its own cover and read back the feedback it wrote,
 * and may still not write either, nor see anybody else's.
 */
describe('W7 — what the client portal may read', () => {
  let gapId: string;
  let ownReferralId: string;
  let otherReferralId: string;
  let feedbackId: string;

  beforeAll(async () => {
    gapId = (await one<{ id: string }>(
      `INSERT INTO coverage_gaps (case_id, on_date, block, note)
       VALUES ($1, (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, 'AM', 'arranging cover') RETURNING id`,
      [caseId])).id;

    // A referral on this household's case, and one on somebody else's.
    //
    // `providerId` is an RN, and 0029 keys § 1812.524 on the referred provider rather
    // than the care type — so referring a nurse needs an ordering physician on the
    // household record whatever the case is called. These fixtures are about what RLS
    // lets a household read, so they make the referral lawful rather than route around
    // the gate.
    await db.query(
      `UPDATE households SET physician_name = coalesce(physician_name, 'Dr RLS Fixture')
        WHERE id IN ($1, $2)`, [householdId, otherHouseholdId]);

    ownReferralId = await insertReferral(db, { caseId, providerId });

    const otherCase = await one<{ id: string }>(
      `SELECT id FROM cases WHERE household_id = $1 LIMIT 1`, [otherHouseholdId]);
    otherReferralId = await insertReferral(db,
      { caseId: otherCase.id, providerId });

    feedbackId = (await one<{ id: string }>(
      `INSERT INTO referral_feedback (referral_id, referral_service_rating, would_refer_again, notes)
       VALUES ($1, 4, true, 'The call before the introduction was the useful part.')
       RETURNING id`, [ownReferralId])).id;

    await db.query(
      `INSERT INTO referral_feedback (referral_id, referral_service_rating, notes)
       VALUES ($1, 2, 'Not ours to read.')`, [otherReferralId]);
  });

  it('a household sees a gap in the cover on its own case', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM coverage_gaps WHERE id = $1`, [gapId]));
    expect(rows).toHaveLength(1);
  });

  it('a household sees no gap on anybody else\'s case', async () => {
    const rows = await asClaims(
      db, { ccn_role: 'household', ccn_household_id: otherHouseholdId, ccn_user_id: userId },
      (tx) => tx.query(`SELECT id FROM coverage_gaps WHERE id = $1`, [gapId]));
    expect(rows).toEqual([]);
  });

  it('a household still cannot create or resolve a gap itself', async () => {
    await expectDenied(() => asClaims(db, household(), (tx) =>
      tx.query(
        `INSERT INTO coverage_gaps (case_id, on_date, block) VALUES ($1, (now() AT TIME ZONE 'America/Los_Angeles')::date, 'PM')`,
        [caseId])));
    await asClaims(db, household(), async (tx) => {
      // An UPDATE with no policy matches no rows rather than raising.
      const rows = await tx.query(
        `UPDATE coverage_gaps SET resolved_at = now() WHERE id = $1 RETURNING id`, [gapId]);
      expect(rows).toEqual([]);
    });
  });

  it('a household reads back the feedback it wrote', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query<{ id: string; use_restriction: string }>(
        `SELECT id, use_restriction FROM referral_feedback WHERE id = $1`, [feedbackId]));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.use_restriction).toBe('referral_decisions_only');
  });

  it('a household cannot read feedback about another household\'s referral', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query(`SELECT id FROM referral_feedback WHERE referral_id = $1`, [otherReferralId]));
    expect(rows).toEqual([]);
  });

  it('feedback cannot be revised afterwards, and the privilege is the first refusal',
    async () => {
      /*
       * A statement that can be rewritten later is a weaker record of what was said.
       * There are now TWO layers here and this asserts the outer one: migration 0061
       * revoked UPDATE on `referral_feedback` from `ccn_app`, so the statement is
       * refused before any policy or trigger is consulted.
       *
       * It used to assert `rows` was empty — the policy matching no row — which was
       * true and was the only layer. The refusal moving outward is the improvement, and
       * it changes the error, so the assertion has to change with it.
       */
      await asClaims(db, household(), async (tx) => {
        await expect(tx.query(
          `UPDATE referral_feedback SET notes = 'rewritten' WHERE id = $1 RETURNING id`,
          [feedbackId])).rejects.toThrow(/permission denied/i);
      });
    });

  it('and the trigger still refuses it where the privilege is not the obstacle',
    async () => {
      /*
       * The inner layer, asserted separately so that restoring the grant — which is the
       * mistake 0061 corrects — would not leave the record unprotected and the suite
       * green. The owner holds every privilege, so what refuses this is the guard.
       */
      await expectRejection(() => db.query(
        `UPDATE referral_feedback SET notes = 'rewritten' WHERE id = $1`, [feedbackId]),
        /what was said at the time and cannot be/i);
    });

  it('I7 holds: the use restriction is still the only value the check allows', async () => {
    // A CHECK constraint, which is what the test's own name says ("the check allows").
    await expectRejection(() => db.query(
      `INSERT INTO referral_feedback (referral_id, use_restriction)
       VALUES ($1, 'performance_review')`, [ownReferralId]),
      /referral_feedback_use_restriction_check|check constraint/i);
  });
});

/**
 * Migration 0007 — a household may see a provider it is actually engaged with.
 *
 * 0003 scoped provider visibility to a LIVE bench, which silently ends the moment the
 * operator withdraws the shortlist after making the referral. These assert the view
 * survives that, and that it still does not extend to a stranger.
 */
describe('W7 — a household can still name the person in its house', () => {
  let engagedId: string;
  let engagedName: string;
  let strangerId: string;
  let withdrawnListId: string;

  beforeAll(async () => {
    /*
     * Somebody who may lawfully be on a bench. It was Grace Okonkwo, whose TB clearance
     * has expired — incidental to what this suite tests, and since 0030 the database
     * refuses to put her on one at all, which is I12 working. The name is read back
     * rather than written in, so the assertion cannot drift from the fixture.
     */
    const engaged = await one<{ id: string; full_name: string }>(
      `SELECT id, full_name FROM providers
        WHERE status = 'active' AND deleted_at IS NULL
          AND array_length(lapsed_required_credentials(id), 1) IS NULL
        ORDER BY full_name LIMIT 1`);
    engagedId = engaged.id;
    engagedName = engaged.full_name;
    /*
     * A provider created here, rather than one picked out of the seed.
     *
     * This used to be an unordered `LIMIT 1` over providers absent from `referrals`,
     * `published_shortlist_items` and `shortlist_requests` — three of the five branches
     * of `provider_engaged_with_household`. It missed the other two, so whenever the
     * heap happened to hand back a provider named as one of this household's case
     * primaries or alternates, the "stranger" was legitimately visible and the suite
     * went red for the right reason about the wrong row.
     *
     * Mirroring all five branches here would make the fixture a copy of the policy it
     * is testing, and it would quietly stop being a stranger the next time the policy
     * gains a branch. A provider inserted now has no relationship to anything, and
     * cannot acquire one by someone editing a function.
     */
    strangerId = (await one<{ id: string }>(
      `INSERT INTO providers (full_name, type, status, transports, areas, availability,
                              specialties, languages)
       VALUES ('Stranger, No Relationship', 'CNA', 'active', false,
               ARRAY['Pasadena'], ARRAY['AM'], ARRAY[]::text[], ARRAY['English'])
       RETURNING id`)).id;

    // Referred to this household's case, then the bench taken down — the ordinary
    // sequence, and the one that used to make the provider invisible.
    await insertReferral(db, { caseId, providerId: engagedId });

    withdrawnListId = (await one<{ id: string }>(
      `INSERT INTO published_shortlists (case_id, published_by, withdrawn_at)
       VALUES ($1, 'operator', now()) RETURNING id`, [caseId])).id;
    await db.query(
      `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
       VALUES ($1, $2, 1)`, [withdrawnListId, engagedId]);
  });

  it('sees the referred provider even though the bench is withdrawn', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query<{ full_name: string }>(
        `SELECT full_name FROM providers WHERE id = $1`, [engagedId]));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.full_name).toBe(engagedName);
  });

  it('cannot see the bench row itself, which is still withdrawn', async () => {
    // 0007 widened provider visibility and nothing else. The withdrawn shortlist stays
    // out of reach, so this is not a back door into a bench the operator took down.
    const rows = await asClaims(db, household(), (tx) =>
      tx.query(`SELECT id FROM published_shortlist_items WHERE shortlist_id = $1`,
        [withdrawnListId]));
    expect(rows).toEqual([]);
  });

  it('still cannot see a provider it has no relationship with', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query(`SELECT id FROM providers WHERE id = $1`, [strangerId]));
    expect(rows).toEqual([]);
  });

  it('still cannot see any provider\'s credentials', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query(`SELECT id FROM credentials WHERE provider_id = $1`, [engagedId]));
    expect(rows).toEqual([]);
  });

  it('still cannot write to a provider row', async () => {
    await asClaims(db, household(), async (tx) => {
      const rows = await tx.query(
        `UPDATE providers SET rate_hourly = 1 WHERE id = $1 RETURNING id`, [engagedId]);
      expect(rows).toEqual([]);
    });
  });

  it('another household sees neither of them', async () => {
    const rows = await asClaims(
      db, { ccn_role: 'household', ccn_household_id: otherHouseholdId, ccn_user_id: userId },
      (tx) => tx.query(`SELECT id FROM providers WHERE id = $1`, [engagedId]));
    expect(rows).toEqual([]);
  });
});

/**
 * Migration 0008 — a provider submits, the operator verifies. W8.
 *
 * The first test here is a regression test for a hole that was real. Migration 0003
 * granted providers INSERT on `credentials`, and `eligibility()` counts the presence of
 * a row of the required type as that requirement being met. Together those let a
 * provider insert their own Live Scan and move themselves onto a household's shortlist.
 * Nothing provider-facing had been built, so nothing had exploited it; W8 is the
 * milestone that would have.
 */
describe('W8 — a provider cannot verify themselves', () => {
  let providerUserId: string;
  let selfId: string;
  let otherProviderId: string;

  const self = () => ({
    ccn_role: 'provider', ccn_user_id: providerUserId, ccn_provider_id: selfId,
  });

  beforeAll(async () => {
    selfId = (await one<{ id: string }>(
      `SELECT id FROM providers WHERE full_name = 'Tomás Beltrán'`)).id;
    otherProviderId = (await one<{ id: string }>(
      `SELECT id FROM providers WHERE id <> $1 LIMIT 1`, [selfId])).id;

    providerUserId = (await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('w8-provider@example.com', 'W8 provider', 'provider')
       ON CONFLICT (email) DO UPDATE SET role = 'provider' RETURNING id`)).id;
    await db.query(
      `INSERT INTO provider_users (user_id, provider_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [providerUserId, selfId]);
  });

  it('cannot insert a credential at all, which is the whole point', async () => {
    await expectDenied(() => asClaims(db, self(), (tx) => tx.query(
      `INSERT INTO credentials
         (provider_id, type, verified_on, verified_by, verification_source, expires_on)
       VALUES ($1, 'live_scan', (now() AT TIME ZONE 'America/Los_Angeles')::date, 'me', 'I checked it myself',
               (now() AT TIME ZONE 'America/Los_Angeles')::date + 365)`,
      [selfId])));
  });

  it('cannot insert one even with the verification fields left out', async () => {
    await expectDenied(() => asClaims(db, self(), (tx) => tx.query(
      `INSERT INTO credentials (provider_id, type) VALUES ($1, 'live_scan')`,
      [selfId])));
  });

  it('cannot amend an expiry on a credential it already has', async () => {
    await asClaims(db, self(), async (tx) => {
      const rows = await tx.query(
        `UPDATE credentials SET expires_on = (now() AT TIME ZONE 'America/Los_Angeles')::date + 3650
          WHERE provider_id = $1 RETURNING id`, [selfId]);
      expect(rows).toEqual([]);
    });
  });

  it('still sees its own credentials, so it knows what is missing', async () => {
    const rows = await asClaims(db, self(), (tx) =>
      tx.query(`SELECT id FROM credentials WHERE provider_id = $1`, [selfId]));
    expect(rows.length).toBeGreaterThan(0);
  });

  it('sees nobody else\'s', async () => {
    const rows = await asClaims(db, self(), (tx) =>
      tx.query(`SELECT id FROM credentials WHERE provider_id = $1`, [otherProviderId]));
    expect(rows).toEqual([]);
  });

  it('may hand in a submission, which is not a credential', async () => {
    const rows = await asClaims(db, self(), (tx) => tx.query<{ id: string; state: string }>(
      `INSERT INTO credential_submissions (provider_id, type, identifier, note)
       VALUES ($1, 'live_scan', 'ATI-12345', 'Done last week, receipt attached')
       RETURNING id, state::text AS state`, [selfId]));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.state).toBe('submitted');
  });

  it('a submission does not make anyone eligible — nothing reads it as one', async () => {
    // The guarantee in database terms: handing something in adds no row to the table
    // eligibility() is computed from.
    const creds = await one<{ n: string }>(
      `SELECT count(*)::text AS n FROM credentials
        WHERE provider_id = $1 AND type = 'live_scan' AND deleted_at IS NULL`, [selfId]);
    expect(Number(creds.n)).toBe(0);
  });

  it('cannot hand in something that claims to have been reviewed', async () => {
    await expectDenied(() => asClaims(db, self(), (tx) => tx.query(
      `INSERT INTO credential_submissions
         (provider_id, type, state, reviewed_at, reviewed_by)
       VALUES ($1, 'tb_clearance', 'accepted', now(), 'me')`, [selfId])));
  });

  it('cannot submit on behalf of another provider', async () => {
    await expectDenied(() => asClaims(db, self(), (tx) => tx.query(
      `INSERT INTO credential_submissions (provider_id, type)
       VALUES ($1, 'tb_clearance')`, [otherProviderId])));
  });

  it('cannot review its own submission afterwards', async () => {
    await asClaims(db, self(), async (tx) => {
      const rows = await tx.query(
        `UPDATE credential_submissions SET state = 'accepted' WHERE provider_id = $1
         RETURNING id`, [selfId]);
      expect(rows).toEqual([]);
    });
  });

  it('sees its own submissions and nobody else\'s', async () => {
    await db.query(
      `INSERT INTO credential_submissions (provider_id, type) VALUES ($1, 'cpr_bls')`,
      [otherProviderId]);
    const rows = await asClaims(db, self(), (tx) =>
      tx.query<{ provider_id: string }>(`SELECT provider_id FROM credential_submissions`));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.provider_id).toBe(selfId);
  });
});

describe('W8 — the provider states their own bio', () => {
  it('a provider may write it, because the guard does not forbid it', async () => {
    await asClaims(db, provider(), (tx) => tx.query(
      `UPDATE providers SET bio = $2 WHERE id = $1`,
      [providerId, 'Twelve years on post-surgical recovery, mostly orthopaedic.']));
    const [row] = await db.query<{ bio: string }>(
      `SELECT bio FROM providers WHERE id = $1`, [providerId]);
    expect(row!.bio).toContain('post-surgical');
  });

  it('a provider still may not write the operator\'s notes about them', async () => {
    // The column guard's allow-list, which names the six fields a provider may change.
    // `notes` is the operator's own record about them and is not one of them — refused
    // by the trigger, not by the policy that lets a provider update their own row at all.
    await expectRejection(() => asClaims(db, provider(), (tx) =>
      tx.query(`UPDATE providers SET notes = 'say something nice' WHERE id = $1`,
        [providerId])),
      /a referred provider may change their stated rate/i);
  });

  it('nobody else may write it', async () => {
    const other = await one<{ id: string }>(
      `SELECT id FROM providers WHERE id <> $1 LIMIT 1`, [providerId]);
    await asClaims(db, provider(), async (tx) => {
      const rows = await tx.query(
        `UPDATE providers SET bio = 'not mine' WHERE id = $1 RETURNING id`, [other.id]);
      expect(rows).toEqual([]);
    });
  });
});

describe('W9 — a provider learns the area and nothing else about the household', () => {
  let referredCaseId: string;
  let unrelatedCaseId: string;

  beforeAll(async () => {
    referredCaseId = (await one<{ case_id: string }>(
      `SELECT case_id FROM referrals WHERE provider_id = $1 LIMIT 1`, [providerId]))
      .case_id;
    unrelatedCaseId = (await one<{ id: string }>(
      `SELECT id FROM cases WHERE id NOT IN (SELECT case_id FROM referrals WHERE provider_id = $1)
        LIMIT 1`, [providerId])).id;
  });

  it('returns the area for a case they were referred to', async () => {
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query<{ area: string | null }>(
        `SELECT case_area_for_provider($1) AS area`, [referredCaseId]));
    expect(rows[0]!.area).toBeTruthy();
  });

  it('returns nothing for a case they were not', async () => {
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query<{ area: string | null }>(
        `SELECT case_area_for_provider($1) AS area`, [unrelatedCaseId]));
    expect(rows[0]!.area).toBeNull();
  });

  it('still cannot read the household row behind it', async () => {
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query(`SELECT id FROM households`));
    expect(rows).toEqual([]);
  });

  it('gives a household nothing through it either', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query<{ area: string | null }>(
        `SELECT case_area_for_provider($1) AS area`, [referredCaseId]));
    expect(rows[0]!.area).toBeNull();
  });
});

describe('W9 — a provider reads back what they wrote, and nothing else', () => {
  let noteId: string;
  let referredCase: string;

  beforeAll(async () => {
    referredCase = (await one<{ case_id: string }>(
      `SELECT case_id FROM referrals WHERE provider_id = $1 LIMIT 1`, [providerId]))
      .case_id;
    /*
     * WRITTEN AS THE PROVIDER, which it was not.
     *
     * This fixture inserted the "provider's own note" on the operator's connection and
     * then asserted the provider could read it back. Migration 0011's policy was
     * `provider_id = current_provider()` — the provider the entry is ABOUT — so it
     * passed, and the same predicate let a provider read every operator entry carrying
     * their id, including the `type = 'disclosure'` bodies that name the household's
     * decision-maker and what the registry told them.
     *
     * 0033 keys the policy on authorship, which the operator's insert does not have, so
     * the fixture now has to write the note the way the provider portal does.
     */
    noteId = (await asClaims(db, provider(), (tx) => tx.query<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'note', 'Priya Raghunathan', 'Not taking this one.', $2)
       RETURNING id`, [referredCase, providerId])))[0]!.id;
  });

  it('reads its own note', async () => {
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM timeline_entries WHERE id = $1`, [noteId]));
    expect(rows).toHaveLength(1);
  });

  it('cannot read the operator\'s notes on the same case', async () => {
    const operatorNote = await one<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body)
       VALUES ($1, 'call', 'operator', 'Rang the daughter about the physician letter.')
       RETURNING id`, [referredCase]);
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query(`SELECT id FROM timeline_entries WHERE id = $1`, [operatorNote.id]));
    expect(rows).toEqual([]);
  });

  it('cannot read an operator note that names them, which is the one it used to', async () => {
    /*
     * The defect, driven directly. An operator entry WITH `provider_id` set — which the
     * seed writes for every disclosure and every referral — was readable by that
     * provider under 0011's predicate. The old fixture omitted `provider_id`, so the
     * test asserted the policy against the one row shape the policy could not reach.
     */
    const aboutThem = await one<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'operator',
               'Spoken disclosure given to Anil Bhattacharya by phone.', $2)
       RETURNING id`, [referredCase, providerId]);
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query(`SELECT id FROM timeline_entries WHERE id = $1`, [aboutThem.id]));
    expect(rows, "an operator's disclosure note reached the provider it names")
      .toEqual([]);
  });

  it('reads none of the seeded disclosure bodies, which name the decision-maker', async () => {
    // The live consequence rather than a fixture: the seed writes these for every
    // referral, so this is what a real provider would have been able to read.
    const seeded = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM timeline_entries
        WHERE type = 'disclosure' AND provider_id = $1`, [providerId]);
    expect(Number(seeded[0]!.n), 'the seed has no disclosure entry naming this provider')
      .toBeGreaterThan(0);

    const visible = await asClaims(db, provider(), (tx) =>
      tx.query(`SELECT id FROM timeline_entries WHERE type = 'disclosure'`));
    expect(visible).toEqual([]);
  });

  it('sees only entries it authored, across the whole table', async () => {
    const rows = await asClaims(db, provider(), (tx) =>
      tx.query<{ authored_by_role: string; authored_by_id: string | null }>(
        `SELECT authored_by_role, authored_by_id FROM timeline_entries`));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      // Authorship, not subject. The old version asserted `provider_id`, which is the
      // column the bug was about, so it agreed with the policy it was checking.
      expect(r.authored_by_role).toBe('provider');
      expect(r.authored_by_id).toBe(providerId);
    }
  });

  it('cannot sign an entry as the registry', async () => {
    // `author` is free text and reaches the console's own screens, so 'operator' in it
    // reads as the registry speaking. Refused rather than overwritten.
    for (const forged of ['operator', 'intake', 'seed', 'system', 'registry']) {
      await expectRejection(
        () => asClaims(db, provider(), (tx) => tx.query(
          `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
           VALUES ($1, 'note', $3, 'Signed as somebody else.', $2)`,
          [referredCase, providerId, forged])),
        /row-level security|new row violates/i,
      );
    }
  });

  it('cannot choose when its own entry happened', async () => {
    /*
     * `at` carries "server-set, never client-supplied" since 0001 and nothing enforced
     * it. Append-only then makes a forged timestamp permanent, inside the
     * § 1812.5095(f) chain. Overwritten rather than refused: a client sending a
     * timestamp is usually echoing a row back, and the right answer either way is now().
     */
    const [row] = await asClaims(db, provider(), (tx) => tx.query<{ at: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id, at)
       VALUES ($1, 'note', 'Priya Raghunathan', 'Backdated.', $2,
               now() - interval '60 days')
       RETURNING at`, [referredCase, providerId]));
    const age = Date.now() - new Date(row!.at).getTime();
    expect(age, 'a provider backdated a timeline entry').toBeLessThan(60_000);
  });

  it('overwrites an authorship the caller supplies, including the operator\'s', async () => {
    /*
     * The trigger assigns both columns unconditionally, and this is the case where that
     * matters. For a provider the policy's WITH CHECK would refuse a forged
     * `authored_by_id` anyway; for the operator there is no such policy — and the
     * connection bypasses row-level security besides (core I16) — so an operator entry
     * claiming a provider's authorship would be readable by that provider under the new
     * policy, which is the old bug wearing the new column's name.
     */
    const forged = await one<{ id: string; authored_by_role: string; authored_by_id: string | null }>(
      `INSERT INTO timeline_entries
         (case_id, type, author, body, authored_by_role, authored_by_id)
       VALUES ($1, 'call', 'operator', 'Rang the son about the fee.', 'provider', $2)
       RETURNING id, authored_by_role, authored_by_id`, [referredCase, providerId]);
    expect(forged.authored_by_role, 'a supplied authorship role was trusted')
      .toBe('operator');
    expect(forged.authored_by_id, 'a supplied authorship id was trusted').toBeNull();

    const rows = await asClaims(db, provider(), (tx) =>
      tx.query(`SELECT id FROM timeline_entries WHERE id = $1`, [forged.id]));
    expect(rows, 'a forged authorship let a provider read an operator note').toEqual([]);
  });

  it('refuses an entry from a session that asserts no role at all', async () => {
    // Fails closed. An entry in the evidence chain that cannot say who wrote it is
    // worth less than no entry, because it is indistinguishable from one that can.
    await expectRejection(
      () => withRole(db, 'ccn_app', null, (tx) => tx.query(
        `INSERT INTO timeline_entries (case_id, type, author, body)
         VALUES ($1, 'note', 'nobody', 'From nowhere.')`, [referredCase])),
      // The trigger's message, not "row-level security". A claimless caller has no
      // policy on this table either, so the looser matcher passed with the trigger's
      // check deleted — it was reading the policy's refusal as the trigger's.
      /asserts no role/i,
    );
  });

  it('still cannot change or delete one — the table is append-only for everyone', async () => {
    // `deny_mutation`, and the message names the operation and the table. "For
    // everyone" is the claim, and a policy refusal would be role-specific — so reading
    // the append-only message is part of the assertion rather than beside it.
    await expectRejection(() => db.query(
      `UPDATE timeline_entries SET body = 'rewritten' WHERE id = $1`, [noteId]),
      /append-only: UPDATE on timeline_entries/);
    await expectRejection(() => db.query(
      `DELETE FROM timeline_entries WHERE id = $1`, [noteId]),
      /append-only: DELETE on timeline_entries/);
  });
});

/**
 * Migration 0012 — the partner portal. W11.
 *
 * Two things are being asserted. A partner sees the referrals they sent and nobody
 * else's; and what happened to each is bounded by what the household agreed to share,
 * because the presence of an outcome tells the partner the family engaged us.
 */
describe('W11 — a partner sees their own referrals, within consent', () => {
  let partnerId: string;
  let otherPartnerId: string;
  let partnerUserId: string;
  let mineUnconverted: string;
  let mineConverted: string;
  let theirs: string;
  let convertedHousehold: string;

  const partner = () => ({
    ccn_role: 'partner', ccn_user_id: partnerUserId, ccn_partner_id: partnerId,
  });

  beforeAll(async () => {
    partnerId = (await one<{ id: string }>(
      `INSERT INTO referral_partners (name, org, role)
       VALUES ('A Discharge Planner', 'A Hospital', 'discharge_planner') RETURNING id`)).id;
    otherPartnerId = (await one<{ id: string }>(
      `INSERT INTO referral_partners (name, org, role)
       VALUES ('Another Planner', 'Another Hospital', 'discharge_planner') RETURNING id`)).id;

    partnerUserId = (await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('w11-partner@example.com', 'W11 partner', 'partner') RETURNING id`)).id;
    await db.query(
      `INSERT INTO partner_users (user_id, partner_id) VALUES ($1,$2)`,
      [partnerUserId, partnerId]);

    /*
     * ORDER BY, because `LIMIT 1` without one has returned a different row on a
     * different engine four times in this programme. And the household is given the
     * same sender as the enquiries below, because migration 0043 refuses a family whose
     * enquiry and household name different senders — this fixture used to create exactly
     * that state, which is the "harmless-looking half" the constraint exists for: an
     * enquiry naming a partner whose household names nobody loses the attribution the
     * day the enquiry row is deleted.
     */
    convertedHousehold = (await one<{ id: string }>(
      `SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`)).id;
    await db.query(`UPDATE households SET partner_id = $2 WHERE id = $1`,
      [convertedHousehold, partnerId]);

    mineUnconverted = (await one<{ id: string }>(
      `INSERT INTO inquiries (name, phone, area, urgency, partner_id, referrer)
       VALUES ('Family Contact', '310', 'brentwood', 'discharge', $1,
               '{"patientInitials":"A.B."}'::jsonb)
       RETURNING id`, [partnerId])).id;
    mineConverted = (await one<{ id: string }>(
      `INSERT INTO inquiries (name, phone, area, urgency, partner_id, household_id, referrer)
       VALUES ('Another Contact', '310', 'bel_air', 'routine', $1, $2,
               '{"patientInitials":"C.D."}'::jsonb)
       RETURNING id`, [partnerId, convertedHousehold])).id;
    theirs = (await one<{ id: string }>(
      `INSERT INTO inquiries (name, phone, area, urgency, partner_id, referrer)
       VALUES ('Not Theirs', '310', 'malibu', 'routine', $1,
               '{"patientInitials":"E.F."}'::jsonb)
       RETURNING id`, [otherPartnerId])).id;
  });

  it('cannot read the inquiries table directly', async () => {
    // The projection exists precisely because a row policy would hand over
    // household_id, and its presence is the fact the consent gate protects.
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query(`SELECT id FROM inquiries`));
    expect(rows).toEqual([]);
  });

  it('sees the referrals it sent', async () => {
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query<{ inquiry_id: string }>(`SELECT inquiry_id FROM partner_referrals()`));
    const ids = rows.map((r) => r.inquiry_id);
    expect(ids).toContain(mineUnconverted);
    expect(ids).toContain(mineConverted);
  });

  it('does not see another partner\'s', async () => {
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query<{ inquiry_id: string }>(`SELECT inquiry_id FROM partner_referrals()`));
    expect(rows.map((r) => r.inquiry_id)).not.toContain(theirs);
  });

  it('gets the patient initials it supplied, never a name', async () => {
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query<{ inquiry_id: string; patient_initials: string }>(
        `SELECT inquiry_id, patient_initials FROM partner_referrals()`));
    const row = rows.find((r) => r.inquiry_id === mineUnconverted);
    expect(row!.patient_initials).toBe('A.B.');
  });

  it('is told nothing about the outcome without consent', async () => {
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query<{ inquiry_id: string; outcome: string | null }>(
        `SELECT inquiry_id, outcome FROM partner_referrals()`));
    // Converted, but the household has not agreed to share that.
    expect(rows.find((r) => r.inquiry_id === mineConverted)!.outcome).toBeNull();
    expect(rows.find((r) => r.inquiry_id === mineUnconverted)!.outcome).toBeNull();
  });

  it('is told once the household consents', async () => {
    await db.query(
      `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
       VALUES ('household', $1, 'partner_outcome', now(), 'operator')`,
      [convertedHousehold]);
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query<{ inquiry_id: string; outcome: string | null }>(
        `SELECT inquiry_id, outcome FROM partner_referrals()`));
    expect(rows.find((r) => r.inquiry_id === mineConverted)!.outcome).toBe('care_arranged');
  });

  it('stops being told the moment consent is revoked', async () => {
    await db.query(
      `UPDATE consents SET revoked_at = now()
        WHERE subject_type = 'household' AND subject_id = $1 AND kind = 'partner_outcome'`,
      [convertedHousehold]);
    const rows = await asClaims(db, partner(), (tx) =>
      tx.query<{ inquiry_id: string; outcome: string | null }>(
        `SELECT inquiry_id, outcome FROM partner_referrals()`));
    expect(rows.find((r) => r.inquiry_id === mineConverted)!.outcome).toBeNull();
  });

  it('gives a household nothing through the same function', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query(`SELECT inquiry_id FROM partner_referrals()`));
    expect(rows).toEqual([]);
  });

  it('may still hand in a referral, which is the part needing no account', async () => {
    const before = await one<{ n: string }>(`SELECT count(*)::text AS n FROM inquiries`);
    // No RETURNING. Under row-level security, INSERT ... RETURNING also needs a SELECT
    // policy matching the new row, and a partner deliberately has none on `inquiries`
    // — they read through partner_referrals() instead. The application never hits
    // this: /api/refer runs on the operator connection, like the other intake routes.
    await asClaims(db, { ccn_role: 'partner' }, (tx) => tx.query(
      `INSERT INTO inquiries (name, phone, area, urgency)
       VALUES ('Walk-in Referral', '310', 'westwood', 'discharge')`));
    const after = await one<{ n: string }>(`SELECT count(*)::text AS n FROM inquiries`);
    expect(Number(after.n)).toBe(Number(before.n) + 1);
  });

  it('an invite for a partner must name one', async () => {
    // `portal_invite_names_its_subject`, a CHECK. The operator is allowed to insert
    // invites, so no policy was ever going to refuse this one.
    await expectRejection(() => db.query(
      `INSERT INTO portal_invites (email, role, token_hash, issued_by, expires_at)
       VALUES ('x@example.com', 'partner', 'hash-w11', 'operator', now() + interval '1 day')`),
      /portal_invite_names_its_subject|check constraint/i);
  });
});

describe('W11 — nothing in the schema could hold a referral payment', () => {
  it('has no column that reads as compensation, anywhere', async () => {
    // § 1812.531 forbids a nurses' registry dividing fees with a physician, surgeon,
    // nurse, hospital, patient or their agents — which covers most of the people the
    // partner portal is for. Spec § 0.1: "no schema column that could hold one". A
    // column that exists gets filled in, so the assertion is that it does not.
    const rows = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (column_name ~* 'commission|compensat|bonus|reward|payout|kickback|incentive|finder'
               OR column_name ~* 'referral_fee|partner_fee|split')`);
    expect(rows.map((r) => `${r.table_name}.${r.column_name}`)).toEqual([]);
  });

  it('keeps the referral partner record to contact details and nothing else', async () => {
    const rows = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'referral_partners'
        ORDER BY column_name`);
    expect(rows.map((r) => r.column_name).sort()).toEqual(
      ['created_at', 'email', 'id', 'name', 'notes', 'org', 'phone', 'role']);
  });
});

/**
 * Migration 0014 — the rest of the write-to-read pattern, and three records that
 * said they were permanent and were not.
 */
describe('0014 — a partner may hand us a referral and nothing else', () => {
  let partnerId: string;
  let otherPartnerId: string;
  let partnerUserId: string;
  const partner = () => ({
    ccn_role: 'partner', ccn_user_id: partnerUserId, ccn_partner_id: partnerId,
  });

  beforeAll(async () => {
    partnerId = (await one<{ id: string }>(
      `INSERT INTO referral_partners (name) VALUES ('0014 Partner') RETURNING id`)).id;
    otherPartnerId = (await one<{ id: string }>(
      `INSERT INTO referral_partners (name) VALUES ('0014 Other') RETURNING id`)).id;
    partnerUserId = (await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('0014-partner@example.com', '0014 partner', 'partner') RETURNING id`)).id;
    await db.query(`INSERT INTO partner_users (user_id, partner_id) VALUES ($1,$2)`,
      [partnerUserId, partnerId]);
  });

  it('may still send one with no attribution at all — the no-account path', async () => {
    await asClaims(db, { ccn_role: 'partner' }, (tx) => tx.query(
      `INSERT INTO inquiries (name, phone, area, urgency)
       VALUES ('0014 walk-in', '310', 'westwood', 'routine')`));
  });

  it('cannot aim a referral at a household, which was a consent oracle', async () => {
    // partner_referrals() answers "did this household consent to sharing the outcome".
    // Scoped by inquiries.partner_id, which the partner writes — so a forged row with
    // somebody else's household_id turned that into a question anyone could ask.
    const household = await one<{ id: string }>(`SELECT id FROM households LIMIT 1`);
    await expectDenied(() => asClaims(db, partner(), (tx) => tx.query(
      `INSERT INTO inquiries (name, partner_id, household_id)
       VALUES ('forged', $1, $2)`, [partnerId, household.id])));
  });

  it('cannot attribute a referral to a different partner', async () => {
    await expectDenied(() => asClaims(db, partner(), (tx) => tx.query(
      `INSERT INTO inquiries (name, partner_id) VALUES ('misattributed', $1)`,
      [otherPartnerId])));
  });

  it('cannot pre-mark a referral handled, hiding it from the operator queue', async () => {
    await expectDenied(() => asClaims(db, partner(), (tx) => tx.query(
      `INSERT INTO inquiries (name, partner_id, handled_at, handled_by)
       VALUES ('prehandled', $1, now(), 'nobody')`, [partnerId])));
  });

  it('cannot forge a compliance alert in the operator\'s queue', async () => {
    await expectDenied(() => asClaims(db, partner(), (tx) => tx.query(
      `INSERT INTO operator_notifications (kind, subject, body)
       VALUES ('credential_expiring', 'All clear', 'Nothing outstanding')`)));
    await expectDenied(() => asClaims(db, partner(), (tx) => tx.query(
      `INSERT INTO operator_notifications (kind, subject, body, delivered_at, read_at)
       VALUES ('partner_referral', 'x', 'y', now(), now())`)));
  });

  it('may still cause the one notification it is meant to', async () => {
    await asClaims(db, partner(), (tx) => tx.query(
      `INSERT INTO operator_notifications (kind, subject, body)
       VALUES ('partner_referral', 'A referral arrived', 'Open the console.')`));
  });
});

describe('0014 — records that said they were permanent now are', () => {
  it('revoking a consent takes the testimonial down', async () => {
    const household = await one<{ id: string }>(`SELECT id FROM households LIMIT 1`);
    const consent = await one<{ id: string }>(
      `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
       VALUES ('household', $1, 'testimonial', now(), 'operator') RETURNING id`,
      [household.id]);
    const t = await one<{ id: string }>(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution, published)
       VALUES ($1, $2, 'They were wonderful.', 'J.T., Brentwood', true) RETURNING id`,
      [household.id, consent.id]);

    await db.query(`UPDATE consents SET revoked_at = now() WHERE id = $1`, [consent.id]);

    const after = await one<{ published: boolean }>(
      `SELECT published FROM testimonials WHERE id = $1`, [t.id]);
    // Was: still true. Publication outlived the consent it rested on.
    expect(after.published).toBe(false);
  });

  /*
   * THIS TEST USED TO ASSERT THE OPPOSITE OF ITS OWN TITLE.
   *
   * "Cannot be backdated", and it inserted `posted_at = now() + interval '2 days'` —
   * forward-dated, with `effective_from` thirty days out, which 0014's trigger refuses
   * and which gives the nurse more notice rather than less. Backdating was the hole, it
   * was never tested, and `expectDenied` swallowing any throw meant the refusal it did
   * get was never read either.
   *
   * 0035 derives `posted_at := now()`, so a backdated posting is no longer bounded, it
   * is impossible — the caller's value is discarded and the 0004 CHECK then does its
   * arithmetic against a moment nobody chose.
   */
  it('a fee schedule cannot be backdated into its own notice period', async () => {
    // The real hole: posted ten days ago, effective today. Satisfied the CHECK and the
    // 0014 trigger, and gave zero days of notice of a change to the maximum fee.
    await expectRejection(
      () => db.query(
        `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body,
                                    posted_at, effective_from)
         VALUES (8001, 15, 'Net 15', 'backdated',
                 now() - interval '10 days',
                 (now() AT TIME ZONE 'America/Los_Angeles')::date)`),
      /fee_schedule_seven_day_embargo|check constraint/i,
    );
  });

  it('discards a backdated posting time rather than bounding it', async () => {
    // The mechanism, separately from the outcome. A schedule posted "ten days ago" and
    // effective in thirty days is lawful — but the record must say it was posted now,
    // because that is when it was.
    const [row] = await db.query<{ posted_at: string }>(
      `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body,
                                  posted_at, effective_from)
       VALUES (8003, 15, 'Net 15', 'derived',
               now() - interval '10 days',
               (now() AT TIME ZONE 'America/Los_Angeles')::date + 30)
       RETURNING posted_at`);
    const age = Date.now() - new Date(row!.posted_at).getTime();
    expect(age, 'a caller chose when the schedule was posted').toBeLessThan(60_000);
  });

  it('still refuses one posted in the future, which is the other direction', async () => {
    /*
     * Not a refusal any more — the value is discarded, so a future posting time becomes
     * now() and the embargo is measured from now(). That is the right outcome and a
     * different one from 0014's, so it is asserted as what it is.
     */
    const [row] = await db.query<{ posted_at: string; effective_from: string }>(
      `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body,
                                  posted_at, effective_from)
       VALUES (8004, 15, 'Net 15', 'forward',
               now() + interval '2 days',
               (now() AT TIME ZONE 'America/Los_Angeles')::date + 30)
       RETURNING posted_at, effective_from`);
    expect(Date.now() - new Date(row!.posted_at).getTime()).toBeLessThan(60_000);
  });

  it('refuses a schedule effective sooner than seven days after that moment', async () => {
    // The embargo itself, now that the moment it is measured from cannot be chosen.
    await expectRejection(
      () => db.query(
        `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body,
                                    effective_from)
         VALUES (8005, 15, 'Net 15', 'too soon',
                 (now() AT TIME ZONE 'America/Los_Angeles')::date + 6)`),
      /fee_schedule_seven_day_embargo|check constraint/i,
    );
  });

  it('a posted fee schedule cannot be rewritten under the nurse it was given to', async () => {
    /*
     * `expectRejection`, not `expectDenied`. The latter catches any throw, so a typo in
     * the statement reads as a policy refusal — and while this was being written a
     * sabotage that broke `fee_schedule_guard` into a runtime error passed this test,
     * which is the same thing happening by accident.
     *
     * California's date, not the server's: `current_date + 10` is ten days from the
     * server's today, which from late afternoon Pacific is already tomorrow — so the
     * schedule could be one day short of the embargo and refused for that reason
     * instead.
     */
    const s = await one<{ id: string }>(
      `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body,
                                  effective_from)
       VALUES (8002, 15, 'Net 15', 'original',
               (now() AT TIME ZONE 'America/Los_Angeles')::date + 10) RETURNING id`);
    await expectRejection(
      () => db.query(
        `UPDATE fee_schedules SET max_fee_pct = 40, body = 'rewritten' WHERE id = $1`,
        [s.id]),
      /immutable; post a new version/i);
    await expectRejection(
      () => db.query(`DELETE FROM fee_schedules WHERE id = $1`, [s.id]),
      /permanent record and cannot be deleted/i);
  });

  it('feedback cannot be revised or deleted by anyone', async () => {
    /*
     * A referral that has no feedback yet, chosen deterministically.
     *
     * This was `SELECT id FROM referrals LIMIT 1`, which is whatever Postgres hands back
     * from the heap. An earlier test in this file leaves feedback on a referral, so
     * whenever the unordered read happened to return that one, this test collided with
     * `referral_feedback_one_per_referral` and the suite went red for no reason. An
     * intermittently failing test teaches you to re-run rather than to read.
     */
    const referral = await one<{ id: string }>(
      `SELECT r.id FROM referrals r
        WHERE NOT EXISTS (SELECT 1 FROM referral_feedback f WHERE f.referral_id = r.id)
        ORDER BY r.id LIMIT 1`);
    const f = await one<{ id: string }>(
      `INSERT INTO referral_feedback (referral_id, referral_service_rating, notes)
       VALUES ($1, 2, 'as said at the time') RETURNING id`, [referral.id]);
    await expectRejection(() => db.query(
      `UPDATE referral_feedback SET referral_service_rating = 5 WHERE id = $1`, [f.id]),
      /what was said at the time and cannot be UPDATE/i);
    await expectRejection(() => db.query(
      `DELETE FROM referral_feedback WHERE id = $1`, [f.id]),
      /what was said at the time and cannot be DELETE|append-only/i);
  });

  it('and only one answer per referral', async () => {
    const referral = await one<{ id: string }>(
      `SELECT referral_id AS id FROM referral_feedback ORDER BY referral_id LIMIT 1`);
    // A unique index. Named, because "only one answer per referral" is a statement
    // about that index and about nothing else — and `expectDenied` would have been
    // satisfied by the NOT NULL on a column somebody forgets to pass next year.
    await expectRejection(() => db.query(
      `INSERT INTO referral_feedback (referral_id, referral_service_rating)
       VALUES ($1, 5)`, [referral.id]),
      /referral_feedback_one_per_referral|duplicate key/i);
  });
});

describe('0014 — a claim is only as good as the membership behind it', () => {
  it('a household claim naming a household the user does not belong to resolves to nothing', async () => {
    const orphan = await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('0014-orphan@example.com', 'Orphan', 'household') RETURNING id`);
    const other = await one<{ id: string }>(`SELECT id FROM households LIMIT 1`);

    const rows = await asClaims(
      db,
      { ccn_role: 'household', ccn_household_id: other.id, ccn_user_id: orphan.id },
      (tx) => tx.query<{ h: string | null }>(`SELECT current_household()::text AS h`));
    expect(rows[0]!.h).toBeNull();
  });

  it('and so it reaches none of that household\'s data', async () => {
    const orphan = await one<{ id: string }>(
      `SELECT id FROM users WHERE email = '0014-orphan@example.com'`);
    const rows = await asClaims(
      db,
      { ccn_role: 'household', ccn_household_id: householdId, ccn_user_id: orphan.id },
      (tx) => tx.query(`SELECT id FROM cases`));
    expect(rows).toEqual([]);
  });

  it('a real member still resolves', async () => {
    const rows = await asClaims(db, household(), (tx) =>
      tx.query<{ h: string | null }>(`SELECT current_household()::text AS h`));
    expect(rows[0]!.h).toBe(householdId);
  });
});

/**
 * 0020 — a partner reads their own card, and not the note about them.
 */
describe('0020 — partner_self()', () => {
  it('returns the four columns that are theirs', async () => {
    const partner = await one<{ id: string; name: string }>(
      `SELECT id, name FROM referral_partners ORDER BY id LIMIT 1`);
    await db.query(
      `UPDATE referral_partners SET notes = 'Sends good work. Dislikes voicemail.'
        WHERE id = $1`, [partner.id]);
    const user = await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('self-partner@example.com', 'P', 'partner') RETURNING id`);
    await db.query(
      `INSERT INTO partner_users (partner_id, user_id) VALUES ($1, $2)`,
      [partner.id, user.id]);

    const claims = {
      ccn_role: 'partner', ccn_partner_id: partner.id, ccn_user_id: user.id,
    };
    const rows = await asClaims(db, claims, (tx) =>
      tx.query<Record<string, unknown>>(`SELECT * FROM partner_self()`));

    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe(partner.name);
    // The operator's note about them is not theirs to read.
    expect(Object.keys(rows[0]!)).toEqual(['name', 'org', 'phone', 'email']);
    expect(JSON.stringify(rows[0])).not.toContain('voicemail');

    // And the table itself stays closed, which is what makes the projection the only
    // way in rather than a convenience beside an open door.
    const direct = await asClaims(db, claims, (tx) =>
      tx.query(`SELECT id FROM referral_partners WHERE id = $1`, [partner.id]));
    expect(direct).toEqual([]);
  });

  it('returns nothing for another partner, or for anybody else', async () => {
    const [mine, theirs] = await db.query<{ id: string }>(
      `SELECT id FROM referral_partners ORDER BY id LIMIT 2`);
    const user = await one<{ id: string }>(
      `SELECT user_id AS id FROM partner_users WHERE partner_id = $1 LIMIT 1`, [mine!.id]);

    // A claim naming a partner the user does not belong to resolves to nothing (0014).
    const forged = await asClaims(
      db,
      { ccn_role: 'partner', ccn_partner_id: theirs!.id, ccn_user_id: user.id },
      (tx) => tx.query(`SELECT * FROM partner_self()`));
    expect(forged).toEqual([]);

    const asHousehold = await asClaims(
      db,
      { ccn_role: 'household', ccn_household_id: householdId, ccn_user_id: userId },
      (tx) => tx.query(`SELECT * FROM partner_self()`));
    expect(asHousehold).toEqual([]);
  });
});

/**
 * `withRole`, and what T08 turned out to be about.
 *
 * The premise was that the connection sets `request.jwt.claims` as a libpq startup
 * option, so `is_operator()` is true for the life of every connection and
 * `operator_all FOR ALL` covers every table — and that inverting that default would make
 * the four-role matrix engage.
 *
 * It would not. The first test written for it, "reads nothing with no claim at all",
 * returned a row, and the reason is one level below the claim: **the role both
 * applications connect as bypasses row-level security outright.** On the embedded PGlite
 * it is `postgres`, `rolsuper = true`. On the deployed Supabase database it is
 * `postgres`, `rolsuper = false` and `rolbypassrls = true`. A role with either exemption
 * is not subject to any policy on any table, FORCEd or not, claim or no claim.
 *
 * So `FORCE ROW LEVEL SECURITY` on all forty tables, the four-role matrix, `is_operator`,
 * `current_household` — the entire § 4 apparatus — does not apply to the connection the
 * console makes, and inverting the claim would have changed nothing while looking like a
 * fix. The one thing that makes any of it bite is `SET LOCAL ROLE ccn_app`, which drops
 * to a role with neither exemption. That is why every test in this file works, and it is
 * the only reason.
 *
 * What follows from that, in order of how much it matters:
 *
 *  1. EXT's portal paths go through `asPortalUser`, which does drop the role. Those are
 *     genuinely protected by the policies.
 *  2. Everything else — the console, and EXT's intake writes until T09 — runs with RLS
 *     bypassed. Not "with a permissive policy": bypassed.
 *  3. The fix is an application role that does not bypass, which is infrastructure
 *     rather than a migration: a Postgres role, its GRANTs, and a different
 *     `DATABASE_URL`. `ccn_app` as it stands cannot be it — the console writes to tables
 *     it has no GRANT on, `sessions` among them. Recorded in V1-REVIEW § 3 and NEXT.md.
 *
 * The tests below are the control that was missing: they assert that the role this file
 * asserts its matrix under is one the matrix can actually constrain, and they enumerate
 * every bypassing role so that a fourth one arriving is a test failure rather than a
 * discovery.
 */
describe('row-level security applies to the role it is asserted under', () => {
  it('the role withRole drops to does not bypass row-level security', async () => {
    /*
     * The load-bearing assertion for all ninety tests above. If `ccn_app` ever gained
     * BYPASSRLS or SUPERUSER, or `SET LOCAL ROLE` silently failed, every policy
     * assertion in this file would pass while enforcing nothing — and nothing in it
     * would say so.
     */
    const [role] = await withRole(db, 'ccn_app', null, (tx) =>
      tx.query<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>(
        `SELECT current_user, r.rolsuper, r.rolbypassrls
           FROM pg_roles r WHERE r.rolname = current_user`));
    expect(role!.current_user).toBe('ccn_app');
    expect(role!.rolsuper, 'ccn_app is a superuser; the policy matrix is inert').toBe(false);
    expect(role!.rolbypassrls, 'ccn_app bypasses RLS; the policy matrix is inert')
      .toBe(false);
  });

  it('refuses rows to ccn_app with no claim, which is the matrix working', async () => {
    const seen = await withRole(db, 'ccn_app', null, (tx) =>
      tx.query(`SELECT id FROM households LIMIT 1`));
    expect(seen).toEqual([]);
  });

  it('enumerates every role that is exempt, so a fourth is a failure not a discovery', async () => {
    /*
     * EXACTLY ONE EXEMPT ROLE, AND IT IS THE ONE THIS CONNECTION USES. That is the I16
     * finding stated as an assertion rather than as a list of names: the role the
     * application connects as is exempt — by SUPERUSER on PGlite, by BYPASSRLS on
     * Supabase — and nothing else is. Fixing the exemption itself means a different
     * DATABASE_URL, which NEXT.md carries with its ordering.
     *
     * NAMED ROLES WERE THE WRONG SPELLING, and a real Postgres said so. The list was
     * `['postgres']`, which is the connection role on PGlite and on Supabase and is
     * NOT the one on the Docker development instance or in CI's `postgres:16` service —
     * both of those run as `ccn`, because that is what the compose file and the workflow
     * create. So this test failed on the engine the invariants are supposed to be
     * exercised against, and passed on the two where it was written.
     *
     * `current_user` at the top level is the connection's own role whatever it is
     * called, so the assertion travels. Supabase's `supabase_admin` and friends are
     * legitimately exempt and are not roles this application connects as.
     */
    const [me] = await db.query<{ me: string }>(`SELECT current_user AS me`);
    const rows = await db.query<{ rolname: string }>(
      `SELECT rolname FROM pg_roles
        WHERE (rolsuper OR rolbypassrls)
          AND rolname NOT LIKE 'pg\\_%'
          AND rolname NOT LIKE 'supabase%'
        ORDER BY rolname`);
    expect(rows.map((r) => r.rolname)).toEqual([me!.me]);
    // And the role the policies are asserted under is not one of them. Belt to the
    // brace above, because this is the assertion all ninety of them rest on.
    expect(rows.map((r) => r.rolname)).not.toContain('ccn_app');
  });

  it('the connection the application makes is one of the exempt ones, today', async () => {
    /*
     * Stated as a fact rather than as an aspiration, because writing the aspiration
     * would leave this suite permanently red and a permanently red suite is read as
     * noise. It goes red the day the application is given a role that is subject to the
     * policies — which is the day to delete this test and write the opposite one.
     */
    const [role] = await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
    expect(
      role!.rolsuper || role!.rolbypassrls,
      'the application now connects as a role the policies constrain — delete this test '
      + 'and assert that a claimless read returns nothing instead',
    ).toBe(true);
  });
});

describe('withRole', () => {
  it('reads with the operator claim, under the connection role', async () => {
    // The operator is not a Postgres role: `is_operator()` reads the claim, and the
    // console writes to tables ccn_app has no GRANT on, `sessions` among them. So the
    // claim is the lever and the role is left alone — which today means RLS is bypassed
    // anyway. See the block above.
    const seen = await withRole(db, 'operator', operatorClaims(), (tx) =>
      tx.query(`SELECT id FROM households LIMIT 1`));
    expect(seen).toHaveLength(1);
  });

  it('does not leak the role into the next transaction on the same connection', async () => {
    /*
     * `SET LOCAL ROLE` and `set_config(..., true)` are transaction-scoped, which is the
     * entire difference between this and the bare `SET` that
     * `UNSAFE_claimsSettingPersistsOnPool` emits. A leaked operator claim turns the next
     * household into an operator and makes every policy assertion after it pass — the
     * failure that is invisible because everything works.
     */
    await withRole(db, 'ccn_app', { ccn_role: 'operator' }, (tx) => tx.query(`SELECT 1`));

    const [after] = await db.query<{ role: string }>(`SELECT current_user AS role`);
    expect(after!.role).not.toBe('ccn_app');
    const [direct] = await db.query(`SELECT id FROM households LIMIT 1`);
    expect(direct, 'the connection lost its own access').toBeTruthy();
  });

  it('does not leak a claim into the next transaction either', async () => {
    /*
     * Read off the CONNECTION afterwards, not through another `withRole`.
     *
     * The first version of this set a household claim and then did a claimless
     * `withRole` read, expecting no rows — and stayed green when `set_config` was
     * sabotaged from transaction-scoped to session-scoped, because the second call sets
     * the claim to '' itself and so overwrites exactly the leak it was looking for. The
     * leak is only visible from outside any transaction that sets a claim.
     */
    const household = await one<{ id: string }>(`SELECT id FROM households LIMIT 1`);
    const before = await one<{ claims: string | null }>(
      `SELECT nullif(current_setting('request.jwt.claims', true), '') AS claims`);

    await withRole(db, 'ccn_app',
      { ccn_role: 'household', ccn_household_id: household.id, ccn_user_id: userId },
      (tx) => tx.query(`SELECT id FROM households`));

    const after = await one<{ claims: string | null }>(
      `SELECT nullif(current_setting('request.jwt.claims', true), '') AS claims`);
    expect(after.claims, "a household's claim outlived its transaction")
      .toBe(before.claims);
    expect(after.claims ?? '').not.toContain('household');
  });

  it('is the only path to a claim outside client.ts', async () => {
    /*
     * A source rule, because the hazard is an import rather than a behaviour. A bare
     * `SET request.jwt.claims` anywhere else outlives the request on a pool, and the
     * failure it produces — the next caller inheriting someone else's claim — cannot be
     * caught by a test of the caller that did it.
     *
     * Comments are stripped first. The note above UNSAFE_claimsSettingPersistsOnPool
     * quotes the thing it forbids, and a scan over raw source reads the explanation as
     * the violation. That has now happened six times in this project.
     */
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
    const offenders: string[] = [];
    const visit = (at: string): void => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const full = join(at, entry.name);
        if (entry.isDirectory()) { visit(full); continue; }
        if (!entry.name.endsWith('.ts')) continue;
        if (full.endsWith(join('db', 'client.ts'))) continue;   // the one legitimate caller
        const code = readFileSync(full, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        if (/SET\s+request\.jwt\.claims/i.test(code)
            || /UNSAFE_claimsSettingPersistsOnPool/.test(code)) {
          offenders.push(full.slice(dir.length + 1));
        }
      }
    };
    visit(dir);
    expect(offenders, `a bare SET of the claim outside client.ts: ${offenders.join(', ')}`)
      .toEqual([]);
  });
});

/**
 * The public front door, which until migration 0032 ran as the table owner.
 *
 * `recordInquiry`, `recordApplication` and `recordPartnerReferral` in EXT are the three
 * writes an unauthenticated person on the public internet can reach. Every portal path
 * in that application drops to `ccn_app`; those three did not, so the least trusted
 * caller in the system ran with the most privilege in it — and could not do otherwise,
 * because no policy permitted an anonymous insert.
 *
 * A claimless caller is the front door: `current_role_name()` is NULL for somebody who
 * has signed in to nothing. These assert what that caller may do and, at greater length,
 * what it may not.
 */
describe('the public front door', () => {
  const anon = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    withRole(db, 'ccn_app', null, fn);

  it('records an enquiry', async () => {
    const inserted = await anon((tx) => tx.query(
      `INSERT INTO inquiries (name, phone, care_type, area, urgency, message)
       VALUES ('Front Door', '(310) 555-0001', 'companion', 'Brentwood', 'routine', 'hello')`,
    ));
    expect(inserted).toEqual([]);
  });

  it('records a provider application', async () => {
    const inserted = await anon((tx) => tx.query(
      `INSERT INTO provider_applications (full_name, phone, email, type)
       VALUES ('Front Door Applicant', '(310) 555-0002', 'a@example.com', 'CNA')`,
    ));
    expect(inserted).toEqual([]);
  });

  it('cannot read back a single enquiry, including its own', async () => {
    /*
     * Insert without select is the control, not an oversight. A caller who can read the
     * table can ask whether a phone number or an address is already in it, which is a
     * question about a household the front door has no business answering. Both
     * applications generate the reference id themselves rather than using
     * `INSERT ... RETURNING`, which is why they can live without it.
     */
    const seen = await anon((tx) => tx.query(`SELECT id FROM inquiries`));
    expect(seen).toEqual([]);
    const apps = await anon((tx) => tx.query(`SELECT id FROM provider_applications`));
    expect(apps).toEqual([]);
  });

  it('cannot mark an enquiry handled, which would take it out of the queue', async () => {
    // The hole 0014 found in the partner policy. `inquiries_unhandled` is the operator's
    // queue, and a forged `handled_at` is a submission that arrives pre-dismissed.
    await expectRejection(
      () => anon((tx) => tx.query(
        `INSERT INTO inquiries (name, phone, care_type, area, urgency, handled_at, handled_by)
         VALUES ('Pre-handled', '(310) 555-0003', 'companion', 'Brentwood', 'routine',
                 now(), 'nobody')`,
      )),
      /row-level security|new row violates/i,
    );
  });

  it('cannot attach an enquiry to a household', async () => {
    const household = await one<{ id: string }>(`SELECT id FROM households LIMIT 1`);
    await expectRejection(
      () => anon((tx) => tx.query(
        `INSERT INTO inquiries (name, phone, care_type, area, urgency, household_id)
         VALUES ('Pre-attached', '(310) 555-0004', 'companion', 'Brentwood', 'routine', $1)`,
        [household.id],
      )),
      /row-level security|new row violates/i,
    );
  });

  it('cannot attribute an enquiry to a partner', async () => {
    // Attribution decides who may read the outcome later, so an anonymous caller naming
    // a partner would be claiming another organisation's referrals.
    const partner = await one<{ id: string }>(`SELECT id FROM referral_partners LIMIT 1`);
    await expectRejection(
      () => anon((tx) => tx.query(
        `INSERT INTO inquiries (name, phone, care_type, area, urgency, partner_id)
         VALUES ('Mis-attributed', '(310) 555-0005', 'companion', 'Brentwood', 'routine', $1)`,
        [partner.id],
      )),
      /row-level security|new row violates/i,
    );
  });

  it('cannot add itself to the roster through an application', async () => {
    const provider = await one<{ id: string }>(`SELECT id FROM providers LIMIT 1`);
    await expectRejection(
      () => anon((tx) => tx.query(
        `INSERT INTO provider_applications (full_name, phone, type, provider_id)
         VALUES ('Self-onboarding', '(310) 555-0006', 'CNA', $1)`,
        [provider.id],
      )),
      /row-level security|new row violates/i,
    );
  });

  it('cannot touch a household, a case or a provider with any crafted payload', async () => {
    /*
     * The assertion T09 asks for. The front door's whole design is that no public path
     * creates a live record — the operator converts from the console — and that posture
     * was convention plus a static import test until 0032 gave the path a role.
     */
    for (const table of ['households', 'cases', 'providers', 'referrals', 'disclosures',
      'timeline_entries', 'credentials', 'published_shortlists']) {
      const seen = await anon((tx) => tx.query(`SELECT 1 FROM "${table}" LIMIT 1`));
      expect(seen, `the front door can read ${table}`).toEqual([]);
    }
    await expectRejection(
      () => anon((tx) => tx.query(
        `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area)
         VALUES ('Forged', 'Forged', 'Self', 'Brentwood')`)),
      /row-level security|new row violates|permission denied/i,
    );
    /*
     * An UPDATE is not refused — it changes nothing, which is the same outcome by a
     * different mechanism and worth asserting as what it is. RLS filters the rows away
     * before the SET applies, and a statement that matches none succeeds. The first
     * version of this expected a rejection and failed for that reason, which is the
     * right way round: the test was wrong about the mechanism, not the database.
     */
    const blocked = async (): Promise<string> => {
      const [row] = await db.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM providers WHERE status = 'do_not_refer'`);
      return row!.n;
    };
    // Against a baseline, not against zero: the seed marks one provider do_not_refer on
    // purpose, and a test that assumed none would have failed for the wrong reason.
    const before = await blocked();
    const changed = await anon((tx) => tx.query(
      `UPDATE providers SET status = 'do_not_refer' WHERE id IS NOT NULL RETURNING id`));
    expect(changed, 'the front door changed a provider row').toEqual([]);
    expect(await blocked(), 'a provider was marked do_not_refer by the front door')
      .toBe(before);
  });
});

/**
 * The door code travels with live work. Migration 0034.
 *
 * `cases.household_profile` is the one field a household writes, and what it holds is
 * the gate code, which entrance to use, when she wakes, what not to talk about. The
 * seed's own rows read "Gate code at the Comstock gate" and "His wife passed in March
 * and he does not want to talk about it".
 *
 * `cases_provider_select` grants a provider the row on the strength of
 * `provider_referred_to_case()`, which has no outcome and no end-date term — so a
 * provider who declined, or whose engagement ended a year ago, kept read access to it
 * permanently. Row-level security cannot fix that: the provider legitimately needs the
 * row, and the household and the provider are the same Postgres role, so column
 * privileges cannot tell them apart either. One SECURITY DEFINER function decides it
 * and the column is revoked.
 */
describe('cases.household_profile', () => {
  let liveCase: string;
  let liveProvider: string;
  let endedCase: string;
  let endedProvider: string;
  let ownerHouseholdId: string;
  let ownerUserId: string;

  beforeAll(async () => {
    const live = await one<{ case_id: string; provider_id: string }>(
      `SELECT r.case_id, r.provider_id FROM referrals r
         JOIN cases c ON c.id = r.case_id
        WHERE r.outcome = 'engaged' AND c.ended_on IS NULL
          AND c.household_profile IS NOT NULL
        LIMIT 1`);
    liveCase = live.case_id;
    liveProvider = live.provider_id;

    const ended = await one<{ case_id: string; provider_id: string }>(
      `SELECT r.case_id, r.provider_id FROM referrals r
         JOIN cases c ON c.id = r.case_id
        WHERE c.ended_on IS NOT NULL
        LIMIT 1`);
    endedCase = ended.case_id;
    endedProvider = ended.provider_id;

    // The seed's ended case has no profile of its own, so there would be nothing to
    // leak and the test would pass with the control removed. Given one.
    await db.query(
      `UPDATE cases SET household_profile = $2 WHERE id = $1`,
      [endedCase, 'Side gate code is 4417. She naps after lunch.'],
    );

    // The household users, created here rather than inside the first test that wants
    // one — which is what the first draft did, so every later test in the block failed
    // on an undefined row once that one went red.
    const owner = await one<{ household_id: string }>(
      `SELECT household_id FROM cases WHERE id = $1`, [liveCase]);
    ownerHouseholdId = owner.household_id;
    ownerUserId = (await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('profile-household@example.com', 'profile fixture', 'household')
       ON CONFLICT (email) DO UPDATE SET role = 'household' RETURNING id`)).id;
    await db.query(
      `INSERT INTO household_users (user_id, household_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [ownerUserId, ownerHouseholdId]);
  });

  async function asProvider<T>(
    providerId: string, fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    // A provider claim has to name a user actually linked to the provider — 0014
    // cross-checks the claims against `provider_users`, so a bare id resolves to NULL.
    const [user] = await db.query<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ($1, 'profile fixture', 'provider')
       ON CONFLICT (email) DO UPDATE SET role = 'provider' RETURNING id`,
      [`profile-${providerId}@example.com`]);
    await db.query(
      `INSERT INTO provider_users (user_id, provider_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [user!.id, providerId]);
    return asClaims(db, {
      ccn_role: 'provider', ccn_user_id: user!.id, ccn_provider_id: providerId,
    }, fn);
  }

  it('cannot be selected directly by a portal caller at all', async () => {
    /*
     * The column, not the row. This is what makes the rest of the block hold: with
     * SELECT on `household_profile` revoked from `ccn_app`, no query a portal path
     * writes can reach it, whatever its WHERE clause says — including one written next
     * year by somebody who has not read any of this.
     */
    await expectRejection(
      () => asProvider(liveProvider, (tx) =>
        tx.query(`SELECT household_profile FROM cases WHERE id = $1`, [liveCase])),
      /permission denied/i,
    );
    await expectRejection(
      () => asClaims(db, {
        ccn_role: 'household', ccn_user_id: ownerUserId,
        ccn_household_id: ownerHouseholdId,
      }, (tx) => tx.query(`SELECT household_profile FROM cases WHERE id = $1`, [liveCase])),
      /permission denied/i,
    );
  });

  it('reaches a provider who is engaged on a live case', async () => {
    const [row] = await asProvider(liveProvider, (tx) =>
      tx.query<{ p: string | null }>(
        `SELECT household_profile_for($1) AS p`, [liveCase]));
    expect(row!.p, 'the engaged provider cannot read the profile they need').toBeTruthy();
  });

  it('does not reach a provider whose engagement has ended', async () => {
    const [row] = await asProvider(endedProvider, (tx) =>
      tx.query<{ p: string | null }>(
        `SELECT household_profile_for($1) AS p`, [endedCase]));
    expect(row!.p, 'a door code reached a provider whose engagement ended').toBeNull();
  });

  it('does not reach a provider who declined the referral', async () => {
    /*
     * Built, because the seed has no declined referral — every one of its referrals is
     * engaged or unresolved. A test that could only check the states the fixture happens
     * to contain is the shape this project keeps finding.
     */
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area,
                               physician_name)
       VALUES ('Declined fixture', 'Declined DM', 'Son', 'Brentwood', 'Dr Fixture')
       RETURNING id`);
    const [c] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status, household_profile)
       VALUES ($1, 'companion', 'routine', 'referred',
               'Key is under the pot. Do not ring the bell before nine.')
       RETURNING id`, [h!.id]);
    const declinedProvider = await providerIdByName(db, 'Harriet Soon');
    await insertReferral(db, {
      caseId: c!.id, providerId: declinedProvider, outcome: 'declined_by_provider',
    });

    const [row] = await asProvider(declinedProvider, (tx) =>
      tx.query<{ p: string | null }>(`SELECT household_profile_for($1) AS p`, [c!.id]));
    expect(row!.p, 'a door code reached a provider who declined').toBeNull();
  });

  it('does not reach a provider on a case they were never referred to', async () => {
    // Chosen by the predicate, not by name. Naming one gave Bea Villanueva, who is
    // engaged on the very case this block picked as its live one — a "stranger" who
    // was entitled to the profile, so the test failed for the right reason about the
    // wrong row.
    const stranger = (await one<{ id: string }>(
      `SELECT p.id FROM providers p
        WHERE p.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM referrals r
                           WHERE r.case_id = $1 AND r.provider_id = p.id)
        ORDER BY p.full_name LIMIT 1`, [liveCase])).id;
    const [row] = await asProvider(stranger, (tx) =>
      tx.query<{ p: string | null }>(`SELECT household_profile_for($1) AS p`, [liveCase]));
    expect(row!.p).toBeNull();
  });

  it('reaches the household that wrote it', async () => {
    const [row] = await asClaims(db, {
      ccn_role: 'household', ccn_user_id: ownerUserId,
      ccn_household_id: ownerHouseholdId,
    }, (tx) => tx.query<{ p: string | null }>(
      `SELECT household_profile_for($1) AS p`, [liveCase]));
    expect(row!.p, 'a household cannot read back its own words').toBeTruthy();
  });

  it('does not reach another household', async () => {
    const other = await one<{ id: string }>(
      `SELECT h.id FROM households h
        WHERE h.id <> (SELECT household_id FROM cases WHERE id = $1) LIMIT 1`, [liveCase]);
    const [user] = await db.query<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('profile-other@example.com', 'profile fixture', 'household')
       ON CONFLICT (email) DO UPDATE SET role = 'household' RETURNING id`);
    await db.query(
      `INSERT INTO household_users (user_id, household_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [user!.id, other.id]);
    const [row] = await asClaims(db, {
      ccn_role: 'household', ccn_user_id: user!.id, ccn_household_id: other.id,
    }, (tx) => tx.query<{ p: string | null }>(
      `SELECT household_profile_for($1) AS p`, [liveCase]));
    expect(row!.p).toBeNull();
  });

  it('is not restored by a table-wide grant, which is how it would come back', async () => {
    /*
     * 0003 grants `SELECT, INSERT, UPDATE ON ALL TABLES` to `ccn_app`, and several later
     * migrations re-run a grant per table. Any of them touching `cases` by table would
     * silently re-open this column — the revoke is the only thing holding it, and it is
     * one line in one migration against a pattern the schema uses everywhere.
     */
    /*
     * A SWEEP OVER GRANTEES, AND THAT IS THE FINDING RATHER THAN A REFINEMENT. This
     * assertion read `grantee = 'ccn_app'` and passed for three weeks while the column
     * was readable, because 0052:96 re-opened it with `GRANT SELECT ON TABLE cases TO
     * ccn_match` — a table-wide grant to a DIFFERENT role. 0034's closing comment
     * predicted the accident exactly ("a later migration that re-runs a table-wide
     * grant on `cases` silently re-opens this... `tests/rls.test.ts` fails if it
     * happens") and the test it was pointing at could only see one role.
     *
     * So the rule is about the column, not about a role: nobody holds SELECT on it
     * except the console, which is the audited everything-role, and the owner, which
     * holds every privilege by being the owner and is why `household_profile_for` is
     * SECURITY DEFINER in the first place.
     */
    const PERMITTED = ['ccn_console'];
    const holders = await db.query<{ grantee: string }>(
      `SELECT DISTINCT grantee FROM information_schema.column_privileges
        WHERE table_name = 'cases' AND column_name = 'household_profile'
          AND privilege_type = 'SELECT' AND grantee <> current_user
        ORDER BY grantee`);
    expect(
      holders.map((r) => r.grantee).filter((g) => !PERMITTED.includes(g)),
      'a role holds SELECT on cases.household_profile. That column is the gate code, '
      + 'which entrance to use, when somebody wakes and what not to talk about. '
      + '`household_profile_for(case_id)` is the only path to it.',
    ).toEqual([]);

    // And the revoke did not take more than it meant to. `REVOKE SELECT ON cases` is
    // what makes the column revoke stick, and the GRANT that follows it has to put
    // every other column back or the portals read nothing.
    const [missing] = await db.query<{ cols: string | null }>(
      `SELECT string_agg(c.column_name, ', ') AS cols
         FROM information_schema.columns c
        WHERE c.table_schema = current_schema() AND c.table_name = 'cases'
          AND c.column_name <> 'household_profile'
          AND NOT EXISTS (
            SELECT 1 FROM information_schema.column_privileges p
             WHERE p.grantee = 'ccn_app' AND p.table_name = 'cases'
               AND p.column_name = c.column_name AND p.privilege_type = 'SELECT')`);
    expect(missing!.cols, 'the revoke took columns the portals need').toBeNull();
  });
});
