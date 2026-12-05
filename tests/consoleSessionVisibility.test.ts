/**
 * A claimless `ccn_console` sees operator sessions and no others.
 *
 * WHY CLAIMLESS IS THE POINT. `getOperator` reads `sessions` and `users` to decide
 * whether the caller is an operator. It cannot do that under the operator claim: the
 * claim is what the answer is supposed to justify, and `operator_all` would show it
 * every session in the table. So that read ran on the owner's handle — which holds
 * `rolbypassrls` on the deployed database — and was the one place in the console where
 * application code was the whole control.
 *
 * Migration 0042's two policies let it drop to `ccn_console` with no claim and see
 * exactly what it is entitled to. The assertions below are the specification for that:
 * the operator's session is visible, a household's is NOT THERE, and the difference is
 * made by the database rather than by a clause in the query.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import { operatorClaims, withRole } from '../src/db/withRole';

let db: DbHandle;
let operatorToken: string;
let householdToken: string;

/** Exactly the lookup in CCN-Registry's getOperator(), audience predicate included. */
const LOOKUP = `
  SELECT u.id, u.email, u.role::text AS role
    FROM sessions s JOIN users u ON u.id = s.user_id
   WHERE s.token_hash = $1
     AND s.expires_at > now()
     AND s.audience = 'console'
     AND u.role = 'operator'
     AND u.disabled_at IS NULL`;

/** The same lookup with every predicate the CODE supplies taken away. */
const LOOKUP_WITHOUT_PREDICATES = `
  SELECT u.id, u.email, u.role::text AS role
    FROM sessions s JOIN users u ON u.id = s.user_id
   WHERE s.token_hash = $1`;

beforeAll(async () => {
  db = await seededDb();
  operatorToken = 'visibility-operator';
  householdToken = 'visibility-household';
  for (const [role, token] of [['operator', operatorToken], ['household', householdToken]] as const) {
    const [u] = await db.query<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ($1, $1, $2::user_role)
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      [`visibility-${role}@ccn.test`, role],
    );
    await db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day')`,
      [u!.id, token],
    );
  }
});

const asConsoleWithoutClaim = <T>(sql: string, params: unknown[]) =>
  withRole(db, 'ccn_console', null, (tx) => tx.query<T>(sql, params));

describe('the console can sign an operator in without claiming to be one', () => {
  it('finds the operator session with no claim set', async () => {
    const rows = await asConsoleWithoutClaim<{ role: string }>(LOOKUP, [operatorToken]);
    expect(rows, 'a claimless console cannot resolve its own operator; sign-in is broken')
      .toHaveLength(1);
    expect(rows[0]!.role).toBe('operator');
  });

  it('cannot see a household session at all', async () => {
    const rows = await asConsoleWithoutClaim(LOOKUP, [householdToken]);
    expect(rows).toHaveLength(0);
  });

  it('still cannot see it with every code-supplied predicate removed', async () => {
    /*
     * THE ASSERTION THIS FILE EXISTS FOR. Same row, same role, and the query asking only
     * for a token hash — no audience, no role, no disabled_at. Before 0042 this returned
     * the household's row, because the only thing keeping it out was the WHERE clause.
     * It is now invisible, so deleting those predicates changes nothing about what comes
     * back, which is what "the database carries the boundary" has to mean.
     */
    const rows = await asConsoleWithoutClaim(LOOKUP_WITHOUT_PREDICATES, [householdToken]);
    expect(rows, 'a portal session is visible to the console with the predicates gone')
      .toHaveLength(0);

    // And the operator's row is still there on the same stripped query, so the result
    // above is the policy choosing and not the query failing.
    expect(await asConsoleWithoutClaim(LOOKUP_WITHOUT_PREDICATES, [operatorToken]))
      .toHaveLength(1);
  });

  it('cannot see a portal session reading sessions alone, with no join', async () => {
    /*
     * WHAT EACH POLICY IS ACTUALLY DOING, found by sabotage. Making
     * `console_session_select` permissive did not fail any of the assertions above,
     * because they all JOIN `users`, and `console_operator_select` already makes a
     * household's user row invisible — so the join drops the row and the sessions policy
     * never decides anything.
     *
     * This is the query shape where it does decide: `sessions` on its own. No lookup in
     * the console reads the table that way today, which is exactly why the policy needs
     * a test — a control no test can distinguish is either unnecessary or untested, and
     * this one is the second. It is what would hold if a future lookup selected a
     * session first and resolved the user afterwards, which is the obvious way to write
     * it and the way that would quietly reintroduce the hole.
     */
    const bare = `SELECT user_id FROM sessions WHERE token_hash = $1`;
    expect(await asConsoleWithoutClaim(bare, [householdToken]),
      'a portal session is visible reading sessions directly').toHaveLength(0);
    expect(await asConsoleWithoutClaim(bare, [operatorToken]),
      'the operator session must still be readable this way').toHaveLength(1);

    // The owner sees both, which is the baseline these two are measured against.
    expect(await db.query(bare, [householdToken])).toHaveLength(1);
  });

  it('sees only operator rows in users', async () => {
    const roles = await asConsoleWithoutClaim<{ role: string }>(
      `SELECT DISTINCT role::text AS role FROM users`, []);
    expect(roles.map((r) => r.role)).toEqual(['operator']);
  });

  it('the owner, by contrast, sees the household session', async () => {
    // The contrast that makes the three assertions above mean something: on the handle
    // this lookup used to run on, the stripped query returns the row.
    expect(await db.query(LOOKUP_WITHOUT_PREDICATES, [householdToken])).toHaveLength(1);
  });
});

describe('the claim-bearing path is unchanged', () => {
  it('still reads everything it did, because policies are additive', async () => {
    /*
     * 0042 must not narrow the console's ordinary work. `operator_all` matches every row
     * under the claim, and these policies only add rows for a role with no claim — so
     * every screen that reads `users` keeps reading all of it.
     */
    const roles = await withRole(db, 'ccn_console', operatorClaims(), (tx) =>
      tx.query<{ role: string }>(`SELECT DISTINCT role::text AS role FROM users`));
    expect(roles.length, 'the claim-bearing console lost sight of non-operator users')
      .toBeGreaterThan(1);
  });
});
