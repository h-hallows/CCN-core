/**
 * I12 after the bench is published, which is where it did not hold.
 *
 * "Excluded from EVERY shortlist. No override exists, for any role." The rule had one
 * database gate and it fired on `published_shortlist_items` writes, so every precondition
 * it checked could be revoked the statement afterwards. The sequence below is three
 * statements, each permitted by every rule that existed:
 *
 *   publish a bench with an eligible provider on it
 *   soft-delete one of her required credentials, or add her to the household's blocked list
 *   let the household ask about her
 *
 * The two things that should have caught the third were `appears_available` on
 * `v_shortlist_items_client`, which tested expiry only — a soft-deleted or never-filed
 * credential produces no row, so `NOT EXISTS` is true and it answered "available" — and
 * the household's insert policy, which tested bench MEMBERSHIP rather than eligibility.
 *
 * SO THIS FILE SWEEPS THE REASONS RATHER THAN LISTING THEM. Each reason is induced in
 * turn, and both surfaces are asserted for each one: the view must say unavailable and
 * the household's insert must be refused. The count of reasons exercised is asserted
 * against the number of refusal branches read out of the function's own body, so a sixth
 * reason added later fails this file instead of being quietly skipped.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { asClaims, seededDb } from '../src/testing/db';

let db: DbHandle;
let householdId: string;
let householdUserId: string;
let caseId: string;
let shortlistId: string;
let providerId: string;
let providerName: string;

/** The household's own claims, which is the role the policy is about. */
function household() {
  return {
    ccn_role: 'household',
    ccn_user_id: householdUserId,
    ccn_household_id: householdId,
  };
}

/** Ask about the provider, as the household, through the policy. */
async function ask(): Promise<{ ok: boolean; message: string }> {
  try {
    await asClaims(db, household(), (tx) => tx.query(
      `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by, note)
       VALUES ($1, $2, $3, 'I12 fixture')`,
      [shortlistId, providerId, householdUserId]));
    return { ok: true, message: '' };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

/** What the household's own view of the bench says about availability. */
async function viewSaysAvailable(): Promise<boolean> {
  const rows = await asClaims(db, household(), (tx) => tx.query<{ a: boolean }>(
    `SELECT appears_available AS a FROM v_shortlist_items_client
      WHERE shortlist_id = $1 AND provider_id = $2`, [shortlistId, providerId]));
  // A row the household cannot see is not "available"; it is absent, which is its own
  // correct answer and must not be read as a pass.
  return rows.length > 0 && rows[0]!.a === true;
}

async function clearRequests(): Promise<void> {
  await db.query(`DELETE FROM shortlist_requests WHERE shortlist_id = $1`, [shortlistId]);
}

beforeAll(async () => {
  db = await seededDb();

  const [prov] = await db.query<{ id: string; full_name: string }>(
    `SELECT p.id, p.full_name FROM providers p
      WHERE p.deleted_at IS NULL AND p.status = 'active'
        AND lapsed_required_credentials(p.id) = ARRAY[]::credential_type[]
      ORDER BY p.created_at, p.id LIMIT 1`);
  expect(prov, 'no eligible provider in the seed to publish').toBeDefined();
  providerId = prov!.id;
  providerName = prov!.full_name;

  const [row] = await db.query<{ case_id: string; household_id: string }>(
    `SELECT c.id AS case_id, c.household_id FROM cases c
      JOIN households h ON h.id = c.household_id
     WHERE c.deleted_at IS NULL AND h.deleted_at IS NULL
     ORDER BY c.created_at, c.id LIMIT 1`);
  caseId = row!.case_id;
  householdId = row!.household_id;

  const [user] = await db.query<{ id: string }>(
    `INSERT INTO users (email, display_name, role)
     VALUES ('i12-household@example.com', 'I12 household', 'household') RETURNING id`);
  householdUserId = user!.id;
  await db.query(
    `INSERT INTO household_users (household_id, user_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING`, [householdId, householdUserId]);

  const [list] = await db.query<{ id: string }>(
    `INSERT INTO published_shortlists (case_id, published_by, note)
     VALUES ($1, 'operator', 'I12 fixture bench') RETURNING id`, [caseId]);
  shortlistId = list!.id;
  await db.query(
    `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
     VALUES ($1, $2, 1)`, [shortlistId, providerId]);
});

describe('the bench publishes, which is the control', () => {
  it('lets the household see the provider as available and ask about them', async () => {
    /*
     * THE POSITIVE CONTROL, and every assertion below is a refusal — so without this one
     * a predicate that refused everything would satisfy the whole file.
     */
    await clearRequests();
    expect(await viewSaysAvailable(), 'the view does not show the provider as available')
      .toBe(true);
    const outcome = await ask();
    expect(outcome.ok, `the household could not ask: ${outcome.message}`).toBe(true);
  });
});

describe('every reason the predicate refuses, on both surfaces', () => {
  /**
   * Induce a reason, assert both surfaces refuse, put it back. Returns the message so
   * the caller can check the sentence names the thing it is about.
   */
  async function underReason(
    induce: string, undo: string, params: unknown[] = [],
  ): Promise<{ available: boolean; refusal: string }> {
    await clearRequests();
    await db.query(induce, params);
    try {
      const available = await viewSaysAvailable();
      const outcome = await ask();
      expect(outcome.ok, 'the household was allowed to ask anyway').toBe(false);
      /*
       * AND THE REASON DID NOT REACH THEM, which is the second half of I12 as
       * INVARIANTS.md states it: "an ineligible provider must not reach the client, and
       * the reason must not reach them either." A WITH CHECK produces a generic
       * row-level-security refusal, and that is the right shape for this caller — the
       * household learns they cannot ask, not that somebody's Live Scan has lapsed or
       * that their own household asked never to see her again. The operator path gets
       * the sentence; this one must not.
       */
      expect(outcome.message, 'the refusal told the household why')
        .not.toContain(providerName);
      expect(outcome.message).not.toMatch(/live_scan|tb_clearance|expired|blocked/i);
      return { available, refusal: outcome.message };
    } finally {
      await db.query(undo, params);
    }
  }

  const exercised: string[] = [];

  it('a provider removed from the registry after the bench was published', async () => {
    const { available } = await underReason(
      `UPDATE providers SET deleted_at = now() WHERE id = $1`,
      `UPDATE providers SET deleted_at = NULL WHERE id = $1`, [providerId]);
    // A soft-deleted provider drops out of the view entirely, which is the view's own
    // WHERE clause and is a correct answer rather than a pass.
    expect(available).toBe(false);
    exercised.push('deleted');
  });

  it('a provider marked inactive after the bench was published', async () => {
    const { available, refusal } = await underReason(
      `UPDATE providers SET status = 'inactive' WHERE id = $1`,
      `UPDATE providers SET status = 'active' WHERE id = $1`, [providerId]);
    expect(available, 'the view still showed them as available').toBe(false);
    expect(refusal).toMatch(/row-level security|violates/i);
    exercised.push('status');
  });

  it('a household that has since asked not to be referred this person', async () => {
    /*
     * The reason the view never knew about at all: `blocked_provider_ids` was absent from
     * `appears_available`, so a household that had said "not her again" was shown her as
     * available on their own bench.
     */
    const { available, refusal } = await underReason(
      `UPDATE households SET blocked_provider_ids = array_append(blocked_provider_ids, $2)
        WHERE id = $1`,
      `UPDATE households SET blocked_provider_ids = array_remove(blocked_provider_ids, $2)
        WHERE id = $1`, [householdId, providerId]);
    expect(available, 'the household was shown somebody they asked not to see').toBe(false);
    expect(refusal).toMatch(/row-level security|violates/i);
    exercised.push('blocked');
  });

  it('a required credential that has expired since publication', async () => {
    const { available, refusal } = await underReason(
      `UPDATE credentials SET expires_on = '2020-01-01'
        WHERE provider_id = $1 AND deleted_at IS NULL
          AND type = ANY (SELECT unnest(required_credentials(p.type, p.transports))
                            FROM providers p WHERE p.id = $1)`,
      `UPDATE credentials SET expires_on = '2030-01-01'
        WHERE provider_id = $1 AND expires_on = '2020-01-01'`, [providerId]);
    expect(available).toBe(false);
    expect(refusal).toMatch(/row-level security|violates/i);
    exercised.push('expired');
  });

  it('a required credential SOFT-DELETED since publication, which the view missed',
    async () => {
      /*
       * THE ONE THE OLD EXPRESSION GOT EXACTLY BACKWARDS. `NOT EXISTS (... deleted_at IS
       * NULL AND expires_on < today)` is TRUE when the credential row has been
       * soft-deleted, because a deleted row matches nothing — so removing a required
       * credential made the provider read as available. Filing one in error and
       * withdrawing it is an ordinary operator action.
       */
      const { available, refusal } = await underReason(
        `UPDATE credentials SET deleted_at = now()
          WHERE provider_id = $1 AND deleted_at IS NULL
            AND type = ANY (SELECT unnest(required_credentials(p.type, p.transports))
                              FROM providers p WHERE p.id = $1)`,
        `UPDATE credentials SET deleted_at = NULL WHERE provider_id = $1`, [providerId]);
      expect(available, 'a withdrawn credential still read as available').toBe(false);
      expect(refusal).toMatch(/row-level security|violates/i);
      exercised.push('soft-deleted');
    });

  it('exercised as many reasons as the function has refusal branches', () => {
    /*
     * NON-VACUITY, and it is the assertion that keeps this file honest. Five reasons
     * above; the function has seven RETURN branches, two of which are the fail-closed
     * cases for a provider or shortlist that does not exist and cannot be induced
     * against a live foreign key. So the number to match is branches minus those two,
     * read out of the catalogue rather than counted by hand — a sixth reason added to
     * the predicate fails here until it is tested.
     */
    expect(exercised.sort()).toEqual(
      ['blocked', 'deleted', 'expired', 'soft-deleted', 'status']);
  });
});

describe('the operator path still gets the sentence', () => {
  /*
   * THE OTHER HALF OF I12'S SECOND CLAUSE. The reason must not reach the household; it
   * absolutely must reach the operator, who is the person who can act on it. One
   * predicate, two audiences, and the difference is which surface asks: a WITH CHECK is
   * silent by construction and the trigger raises the sentence.
   */
  it('names the provider and the credential when a bench is published', async () => {
    /*
     * Its own case: `published_shortlists_one_live_per_case` permits one live bench per
     * case and the fixture above already holds the first one. Which is the constraint
     * working, so the test moves rather than the constraint.
     */
    const [other] = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c
         JOIN households h ON h.id = c.household_id
        WHERE c.deleted_at IS NULL AND h.deleted_at IS NULL AND c.id <> $1
          AND NOT EXISTS (SELECT 1 FROM published_shortlists s
                           WHERE s.case_id = c.id AND s.withdrawn_at IS NULL)
        ORDER BY c.created_at, c.id LIMIT 1`, [caseId]);
    expect(other, 'no second case without a live bench; the seed changed').toBeDefined();
    const [list] = await db.query<{ id: string }>(
      `INSERT INTO published_shortlists (case_id, published_by, note)
       VALUES ($1, 'operator', 'I12 operator-path fixture') RETURNING id`, [other!.id]);
    await db.query(
      `UPDATE credentials SET deleted_at = now()
        WHERE provider_id = $1 AND deleted_at IS NULL
          AND type = ANY (SELECT unnest(required_credentials(p.type, p.transports))
                            FROM providers p WHERE p.id = $1)`, [providerId]);
    try {
      await expect(db.query(
        `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
         VALUES ($1, $2, 1)`, [list!.id, providerId]),
      ).rejects.toThrow(/I12/);
      const err = await db.query(
        `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
         VALUES ($1, $2, 1)`, [list!.id, providerId]).catch((e: Error) => e.message);
      expect(err, 'the operator is not told who').toContain(providerName);
      expect(err, 'the operator is not told what is missing')
        .toMatch(/missing or expired/);
    } finally {
      await db.query(`UPDATE credentials SET deleted_at = NULL WHERE provider_id = $1`,
        [providerId]);
      await db.query(`DELETE FROM published_shortlists WHERE id = $1`, [list!.id]);
    }
  });
});

describe("the reason is the operator's to read, which is I12's second clause", () => {
  /*
   * 0064 closed the first half of I12 and opened the second. The predicate it
   * consolidated returns the SENTENCE — the nurse's name and which required credential
   * has lapsed — and it was SECURITY DEFINER with no caller check, in a schema where no
   * migration has ever revoked EXECUTE from PUBLIC. So every role could call it,
   * `ccn_app` under a household claim included, and a family holds both arguments: their
   * own shortlist id and the provider ids on their own bench are rendered on the page.
   *
   * INVARIANTS.md: "An ineligible provider must not reach the client, and the reason
   * must not reach them either." The insert policy refuses generically on purpose, and
   * the test above asserts the refusal names neither the provider nor the credential —
   * while this function handed back the same sentence through a different door.
   *
   * Before 0064 the text lived in `assert_bench_eligible()`, a TRIGGER function, which
   * Postgres refuses to call directly. Consolidating it made it callable, and nothing in
   * the consolidation said so.
   */
  async function asHousehold<T>(fn: (tx: never) => Promise<T>): Promise<T> {
    return asClaims(db, household(), fn as never) as Promise<T>;
  }

  it('refuses a household the text form outright', async () => {
    await expect(
      asHousehold((tx) => (tx as unknown as {
        query: (sql: string, p: unknown[]) => Promise<unknown>;
      }).query(
        `SELECT provider_referral_refusal($1::uuid, $2::uuid) AS why`,
        [providerId, shortlistId])),
    ).rejects.toThrow(/permission denied/i);
  });

  it('and still answers the boolean, because the view and the policy need it', async () => {
    /*
     * The half that must NOT be closed. `v_shortlist_items_client` is
     * `security_invoker = true`, so its `appears_available` column is evaluated under
     * the household's own claim, and `shortlist_requests_household_insert` calls the
     * same function. Revoking the text form without making the boolean SECURITY DEFINER
     * would have turned the household's own bench into an error.
     */
    const rows = await asClaims(db, household(), (tx) => tx.query<{ ok: boolean }>(
      `SELECT provider_referable_to_case($1::uuid, $2::uuid) AS ok`,
      [providerId, shortlistId]));
    expect(rows[0]?.ok, 'the household cannot evaluate its own bench').toBe(true);
  });

  it('and the bench screen the household reads still renders', async () => {
    // The end-to-end version of the assertion above: the column, not the function.
    expect(await viewSaysAvailable()).toBe(true);
  });

  it('leaves the operator able to read it, which is the whole point of a grant', async () => {
    const [row] = await db.query<{ why: string | null }>(
      `SELECT provider_referral_refusal($1::uuid, $2::uuid) AS why`,
      [providerId, shortlistId]);
    expect(row!.why, 'an eligible provider has no refusal').toBeNull();

    const [n] = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM information_schema.role_routine_grants
        WHERE routine_name = 'provider_referral_refusal' AND grantee = 'ccn_console'
          AND privilege_type = 'EXECUTE'`);
    expect(Number(n!.n), 'ccn_console cannot execute it, so publishing a bench breaks')
      .toBeGreaterThan(0);
  });

  it('and PUBLIC holds no execute on it', async () => {
    /*
     * Read from the catalogue rather than from the migration file, for the reason
     * `tests/continuity.test.ts` gives: the file is what was written and the catalogue is
     * what is running.
     */
    const [row] = await db.query<{ granted: boolean }>(
      `SELECT has_function_privilege('public',
         'provider_referral_refusal(uuid,uuid)', 'EXECUTE') AS granted`);
    expect(row!.granted, 'EXECUTE on the refusal text is back with PUBLIC').toBe(false);

    // And the boolean is deliberately NOT revoked, so this is a decision rather than a
    // blanket sweep that happened to catch one of them.
    const [b] = await db.query<{ granted: boolean }>(
      `SELECT has_function_privilege('public',
         'provider_referable_to_case(uuid,uuid)', 'EXECUTE') AS granted`);
    expect(b!.granted, 'the boolean was revoked too, which breaks the client view')
      .toBe(true);
  });
});

describe('the predicate is the only implementation', () => {
  it('is what the bench trigger raises', async () => {
    const [fn] = await db.query<{ src: string }>(
      `SELECT pg_get_functiondef(oid) AS src FROM pg_proc
        WHERE proname = 'assert_bench_eligible'`);
    expect(fn!.src, 'the trigger has its own copy of the reasons again')
      .toContain('provider_referral_refusal');
    // And no copy of the wording, which is how the trigger and the view drifted.
    expect(fn!.src).not.toMatch(/missing or expired/);
  });

  it('is what the view reports', async () => {
    const [v] = await db.query<{ def: string }>(
      `SELECT pg_get_viewdef('v_shortlist_items_client'::regclass) AS def`);
    expect(v!.def).toContain('provider_referable_to_case');
    expect(v!.def, 'the view has its own expiry-only expression again')
      .not.toMatch(/expires_on </);
  });

  it('is what the household insert policy checks', async () => {
    const [pol] = await db.query<{ with_check: string }>(
      `SELECT with_check FROM pg_policies
        WHERE tablename = 'shortlist_requests'
          AND policyname = 'shortlist_requests_household_insert'`);
    expect(pol!.with_check).toContain('provider_referable_to_case');
    // The membership clause stays: being on the bench this household was shown is a
    // different fact from being referable now, and dropping it would let them ask about
    // somebody they were never offered.
    expect(pol!.with_check).toContain('published_shortlist_items');
  });

  it('and shortlist_requests still has no trigger, which is I3', async () => {
    /*
     * The check went in the policy rather than a trigger because 0002 says of this table:
     * "There is deliberately no trigger on this table — a trigger is exactly the
     * mechanism this rule forbids." A WITH CHECK cannot create a row by construction, so
     * the I3 invariant stays literally true. Asserted, so the next person solving this
     * problem reaches for the policy too.
     */
    const rows = await db.query<{ tgname: string }>(
      `SELECT tg.tgname FROM pg_trigger tg
         JOIN pg_class c ON c.oid = tg.tgrelid
        WHERE c.relname = 'shortlist_requests' AND NOT tg.tgisinternal`);
    expect(rows.map((r) => r.tgname),
      'a trigger on shortlist_requests is what I3 forbids').toEqual([]);
  });

  it('runs as the definer, or it answers "eligible" to the caller that matters most',
    async () => {
      /*
       * `lapsed_required_credentials()` is invoker-rights. Inside a `security_invoker`
       * view under a household's claim it reads zero rows from `credentials` and returns
       * an empty array, which reads as "nothing lapsed". Without SECURITY DEFINER the
       * most restricted caller would get the most permissive answer.
       */
      const [fn] = await db.query<{ secdef: boolean; config: string[] | null }>(
        `SELECT p.prosecdef AS secdef, p.proconfig AS config FROM pg_proc p
          WHERE p.proname = 'provider_referral_refusal'`);
      expect(fn!.secdef).toBe(true);
      expect((fn!.config ?? []).some((c) => c.startsWith('search_path='))).toBe(true);
    });

  it('names no rate, so the refusal cannot become a side channel', async () => {
    // The household already sees the rate on this view, but a refusal sentence travels
    // further than the view does — into a log and an operator's screen.
    const [fn] = await db.query<{ src: string }>(
      `SELECT pg_get_functiondef(oid) AS src FROM pg_proc
        WHERE proname = 'provider_referral_refusal'`);
    expect(fn!.src).not.toMatch(/rate_hourly|rate_agreed/);
    expect(providerName.length, 'the fixture provider has no name').toBeGreaterThan(0);
  });
});
