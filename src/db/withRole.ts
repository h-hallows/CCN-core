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
 *   - The operator is NOT a Postgres role. `is_operator()` reads the claim, and the
 *     console connects as the table owner — which is still subject to policy, because
 *     0003 applies `FORCE ROW LEVEL SECURITY` to every table. So for operator work the
 *     claim alone is the lever, and `SET LOCAL ROLE ccn_app` would be wrong: the console
 *     writes to tables `ccn_app` has no GRANT on, including `sessions`, which it must
 *     delete from to revoke portal access.
 *
 * `SET LOCAL` and `set_config(..., true)`, both scoped to the transaction, so nothing
 * leaks onto the next request sharing the connection. That is not a theoretical concern:
 * a leaked operator claim turns a household into an operator and makes every policy
 * assertion in every later query pass.
 */
import type { DbHandle, Tx } from './client';
import type { Claims } from './client';

/** Who the statements run as. See the note above on why these two differ. */
export type RoleName = 'operator' | 'ccn_app';

export async function withRole<T>(
  handle: DbHandle,
  role: RoleName,
  claims: Claims | null,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return handle.transaction(async (tx) => {
    if (role === 'ccn_app') {
      // Switch off the owning role first. Postgres exempts a superuser from row-level
      // security outright, and a table owner unless the table is FORCEd — so running as
      // the connection's default role would satisfy a policy matrix while enforcing
      // none of it.
      await tx.query(`SET LOCAL ROLE ccn_app`);
    }
    await tx.query(
      `SELECT set_config('request.jwt.claims', $1, true)`,
      [claims ? JSON.stringify(claims) : ''],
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
