/**
 * The one documented way to run statements as somebody other than the connection's
 * default.
 *
 * WHAT WAS WRONG. `connect()` sets `request.jwt.claims` as a libpq **startup option**,
 * with `OPERATOR_CLAIMS = { ccn_role: 'operator' }`. A startup option is permanent for
 * the life of the connection, so `is_operator()` is true on every connection in the
 * pool, and `operator_all FOR ALL USING (is_operator())` — the default policy migration
 * 0003 puts on every table — applies to everything. The four-role matrix engages only
 * when a caller overrides the claim inside a transaction, and for a long time the only
 * code that did was this package's own test helper.
 *
 * `claimsSetting()` made it worse by existing: it emitted a bare `SET`, which on a pool
 * survives the request and reaches whatever runs next on that connection. It is now
 * `UNSAFE_claimsSettingPersistsOnPool`, so reaching for it is a decision rather than an
 * autocomplete.
 *
 * THE ROLE AND THE CLAIM ARE TWO DIFFERENT LEVERS, and which you need depends on who is
 * asking.
 *
 *   - `ccn_app` is the non-owning role the portals use. `SET LOCAL ROLE ccn_app` plus a
 *     claim is the full drop: the policies decide, and the GRANTs decide as well, so a
 *     table the role was never granted is refused before any policy is consulted. That
 *     is right for an unauthenticated or household-facing path.
 *
 *   - The operator is NOT a Postgres role. `is_operator()` reads the claim, so
 *     `'operator'` sets the claim and changes no role at all.
 *
 *     THIS USED TO SAY the console "connects as the table owner — which is still subject
 *     to policy, because 0003 applies FORCE ROW LEVEL SECURITY to every table", and that
 *     is wrong on the database this ships on. FORCE makes an OWNER subject to policy; it
 *     does nothing about `rolbypassrls`, and on the deployed Supabase database the
 *     connecting role has it. So `'operator'` alone leaves every policy inert, and has
 *     done since the first deployment. INVARIANTS.md I16 and `tests/rls.test.ts` carry
 *     the detail. The sentence was not a typo — it was the reason nobody looked for this
 *     for weeks, which is why it is corrected here in place rather than deleted.
 *
 *   - `ccn_console` (migration 0040) is what `'operator'` should have been paired with
 *     all along: a role with neither exemption, granted SELECT/INSERT/UPDATE on every
 *     table and DELETE on `sessions` alone — which is why it exists rather than reusing
 *     `ccn_app`, whose grants stop short of what the console writes and which
 *     INVARIANTS.md forbids giving DELETE to, since it is the role the public front door
 *     runs as. Passing it sets the claim AND drops the role, so the operator policies
 *     decide the rows and the GRANTs decide the tables.
 *
 *     Nothing in the console passes it yet. Its 112 call sites run on the owner's handle,
 *     and moving them is verifiable against the live console rather than inferrable.
 *
 * `SET LOCAL` and `set_config(..., true)`, both scoped to the transaction, so nothing
 * leaks onto the next request sharing the connection. That is not a theoretical concern:
 * a leaked operator claim turns a household into an operator and makes every policy
 * assertion in every later query pass.
 */
import type { DbHandle, Tx } from './client';
import type { Claims } from './client';

/** Who the statements run as. See the note above on why these differ. */
export type RoleName = 'operator' | 'ccn_app' | 'ccn_console' | 'ccn_match';

/**
 * The roles that are an actual `SET LOCAL ROLE`, as opposed to a claim.
 *
 * A list rather than a comparison, so that adding a role and forgetting to drop to it is
 * a change to this line instead of a silent third case falling through to "claim only" —
 * which is the shape of the defect this module documents.
 */
const POSTGRES_ROLES: readonly RoleName[] = ['ccn_app', 'ccn_console', 'ccn_match'];

export async function withRole<T>(
  handle: DbHandle,
  role: RoleName,
  claims: Claims | null,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return handle.transaction(async (tx) => {
    if (POSTGRES_ROLES.includes(role)) {
      // Switch off the owning role first. Postgres exempts a superuser from row-level
      // security outright, a table owner unless the table is FORCEd, and any role with
      // `rolbypassrls` always — so running as the connection's default role would
      // satisfy a policy matrix while enforcing none of it.
      //
      // Interpolated from the union type, not from a caller's string: `SET LOCAL ROLE`
      // takes no parameter, so this is the one statement here that cannot be bound, and
      // the type is what keeps it from being a hole.
      await tx.query(`SET LOCAL ROLE ${role}`);
    }
    await tx.query(
      `SELECT set_config('request.jwt.claims', $1, true)`,
      [claims ? JSON.stringify(claims) : ''],
    );
    /*
     * A CEILING ON THE STATEMENT, SET WHERE IT PROVABLY LANDS.
     *
     * `pg` can ask for `statement_timeout` in the startup packet, and on the deployed
     * database it does not arrive: Supavisor drops it along with `options`. Measured on
     * 6 December 2026 — asking for 12345 ms, the session reported Supabase's own 2min,
     * and `lock_timeout` sent through `options` came back 0. `SET LOCAL` inside a
     * transaction came back as asked. So this is the one place a timeout can be stated
     * and relied on, and every console statement goes through here.
     *
     * Two minutes is the default it replaces, and two minutes of a held connection is
     * the pool-saturation failure described in client.ts arriving by the back door: one
     * runaway page view parks sixteen connections for that long. The ceiling is on the
     * STATEMENT rather than on the transaction so that a slow screen fails naming the
     * query, which is the thing that would need fixing.
     *
     * `set_config(..., true)` rather than `SET LOCAL` because the value is a parameter.
     * Same scope: transaction-local either way, reverted on COMMIT or ROLLBACK.
     */
    await tx.query(
      `SELECT set_config('statement_timeout', $1, true)`,
      [statementTimeout(process.env)],
    );
    return fn(tx);
  });
}

/**
 * The claims an operator session asserts.
 *
 * A function rather than a constant, because a constant invites being passed to
 * something that sets it permanently — which is the bug this module exists to describe.
 */
export function operatorClaims(): Claims {
  return { ccn_role: 'operator' };
}

/**
 * The per-statement ceiling, in milliseconds, as a string Postgres accepts.
 *
 * Overridable because the right number is a property of the deployment rather than of
 * this library: 20 seconds is far longer than any screen in either application takes
 * today, and a report that runs for a minute is a report that should say so rather than
 * one this file should quietly permit.
 */
export function statementTimeout(env: NodeJS.ProcessEnv): string {
  const raw = env.DATABASE_STATEMENT_TIMEOUT_MS?.trim();
  const n = raw ? Number(raw) : NaN;
  return `${Number.isFinite(n) && n > 0 ? Math.floor(n) : 20_000}`;
}
