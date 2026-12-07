/**
 * `ccn_console`: the role that will make the console's connection subject to the policy
 * matrix, proved to constrain before anything is pointed at it.
 *
 * THE STATE THIS IS ABOUT. Both applications connect as `postgres`, which on the
 * deployed Supabase database has `rolbypassrls = true`. Either that or superuser means
 * no policy on any table applies — so `FORCE ROW LEVEL SECURITY` on every table, the
 * four-role matrix in migration 0003 and `is_operator()` constrain the public platform's
 * portal paths, which drop to `ccn_app`, and constrain nothing the console does.
 * INVARIANTS.md I16 states it; `tests/rls.test.ts` asserts it so it cannot drift.
 *
 * WHY A TEST FILE FOR AN UNUSED ROLE. Nothing connects as `ccn_console` and no call site
 * drops to it yet: moving the console's 112 `getDb()` call sites is verifiable against
 * the live console and should not be inferred. A role created now and adopted later is
 * exactly the shape that gets adopted wrongly — the grants half-remembered, the
 * exemptions never checked — so these tests fix what it is FOR while the reasoning is
 * still in front of somebody. They are the specification the adoption has to satisfy.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import { operatorClaims, withRole } from '../src/db/withRole';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

/** Every table the policy matrix covers, which is every table in the schema. */
async function tables(): Promise<string[]> {
  const rows = await db.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
  return rows.map((r) => r.tablename);
}

describe('the role itself', () => {
  it('exists, and has neither exemption', async () => {
    const [role] = await db.query<{
      rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean;
      rolcreatedb: boolean; rolcreaterole: boolean; rolreplication: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreatedb, rolcreaterole,
              rolreplication
         FROM pg_roles WHERE rolname = 'ccn_console'`);
    expect(role, 'migration 0040 did not create ccn_console').toBeTruthy();
    expect(role!.rolsuper, 'a superuser is exempt from every policy').toBe(false);
    expect(role!.rolbypassrls, 'the one attribute this role exists to not have')
      .toBe(false);

    /*
     * LOGIN, since migration 0045. This test said `false` for as long as 0040's
     * "a deployment decision" was undecided, and the decision went the other way:
     * `DATABASE_URL` names this role, so the connection the applications open is the
     * constrained one and a call site that forgets `consoleDb()` is refused by the
     * GRANTs instead of silently running as the owner.
     *
     * The flip is only safe because of the lines under it, and on a managed Postgres
     * this file is the ONLY place they can live: `postgres` on Supabase is not a
     * superuser, and Postgres refuses an `ALTER ROLE` that so much as mentions
     * SUPERUSER, BYPASSRLS or REPLICATION from a role that lacks it — even to set the
     * default. 0045 tried and the deployed database rejected the migration. A rule the
     * schema cannot state is a rule a test has to. A login turns this
     * role from something reachable by `SET ROLE` from an already-trusted connection
     * into something reachable by anybody holding a password, so what it must NOT be
     * stops being a detail of the role matrix and becomes the boundary itself. The
     * password is not in this repository and is not in the migration — 0045 says why.
     */
    expect(role!.rolcanlogin, 'migration 0045 points DATABASE_URL at this role').toBe(true);
    expect(role!.rolcreatedb).toBe(false);
    expect(role!.rolcreaterole, 'CREATEROLE can grant itself anything short of superuser')
      .toBe(false);
    expect(role!.rolreplication, 'replication reads every row on disk, policies included')
      .toBe(false);
  });

  it('is a member of no role, so it cannot SET ROLE its way back to the owner', async () => {
    /*
     * The exemptions above are role ATTRIBUTES, and attributes are not inherited through
     * membership — which is exactly what makes this a separate assertion rather than a
     * restatement. `GRANT postgres TO ccn_console` would not give this role
     * `rolbypassrls`; it would give it the ability to `SET ROLE postgres` and have the
     * attribute that way, in one statement, from inside the application's own
     * connection. Every assertion in this file would still pass.
     *
     * So the rule is the empty set, not a list of forbidden memberships: a membership
     * granted for a good reason is still a route out of the role matrix, and the place
     * to argue about it is a migration that makes this test red.
     */
    const rows = await db.query<{ member_of: string }>(
      `SELECT r.rolname AS member_of
         FROM pg_auth_members m
         JOIN pg_roles r ON r.oid = m.roleid
         JOIN pg_roles c ON c.oid = m.member
        WHERE c.rolname = 'ccn_console'
        ORDER BY 1`);
    expect(rows.map((r) => r.member_of),
      'a membership here is a SET ROLE away from whatever that role is exempt from')
      .toEqual([]);
  });

  it('is actually what statements run as when withRole is given it', async () => {
    /*
     * `SET LOCAL ROLE` failing silently would make every assertion below describe the
     * owner instead, and the owner passes some of them. So this reads back who it is.
     */
    const [who] = await withRole(db, 'ccn_console', operatorClaims(), (tx) =>
      tx.query<{ current_user: string; rolbypassrls: boolean }>(
        `SELECT current_user, r.rolbypassrls
           FROM pg_roles r WHERE r.rolname = current_user`));
    expect(who!.current_user).toBe('ccn_console');
    expect(who!.rolbypassrls).toBe(false);
  });
});

describe('what it may touch', () => {
  it('can read and write every table, so no screen breaks on a missing grant', async () => {
    // Migration 0040 grants ON ALL TABLES and deliberately sets NO default privileges
    // for tables, so a table added later is granted on purpose or not at all. This is
    // the "not at all" alarm: it names the table rather than leaving the console unable
    // to read a screen nobody has opened yet.
    const missing: string[] = [];
    for (const t of await tables()) {
      const [p] = await db.query<{ s: boolean; i: boolean; u: boolean }>(
        `SELECT has_table_privilege('ccn_console', $1, 'SELECT') AS s,
                has_table_privilege('ccn_console', $1, 'INSERT') AS i,
                has_table_privilege('ccn_console', $1, 'UPDATE') AS u`, [t]);
      if (!p!.s || !p!.i || !p!.u) missing.push(t);
    }
    expect(missing, 'these tables are not granted to ccn_console. A table added after '
      + 'migration 0040 needs its grant written down — 0040 says why there are no '
      + 'default privileges for tables.').toEqual([]);
  });

  it('may delete from sessions and from nothing else', async () => {
    const deletable: string[] = [];
    for (const t of await tables()) {
      const [p] = await db.query<{ d: boolean }>(
        `SELECT has_table_privilege('ccn_console', $1, 'DELETE') AS d`, [t]);
      if (p!.d) deletable.push(t);
    }
    expect(deletable, 'sessions holds live sign-ins and is the only table the console '
      + 'deletes from — auth.ts twice and portalAccess.ts once. Everything else here is '
      + 'a compliance record.').toEqual(['sessions']);
  });

  it('may truncate nothing', async () => {
    // Migration 0031 exists because TRUNCATE is a deletion the DELETE triggers never
    // see. A grant is the only layer that stops it before the trigger would have.
    const truncatable: string[] = [];
    for (const t of await tables()) {
      const [p] = await db.query<{ t: boolean }>(
        `SELECT has_table_privilege('ccn_console', $1, 'TRUNCATE') AS t`, [t]);
      if (p!.t) truncatable.push(t);
    }
    expect(truncatable).toEqual([]);
  });

  it('reaches the sequences, including ones added after this migration', async () => {
    /*
     * The trap 0005 already stepped in: it grants `rate_limit_hits_id_seq` by name, so
     * the next `bigserial` a migration adds is INSERTable on the table and refused on
     * its sequence. 0040 sets default privileges for sequences for exactly this, and
     * this test proves the default applies rather than only the explicit grant.
     */
    await db.query(`CREATE TABLE IF NOT EXISTS seq_grant_probe (id bigserial PRIMARY KEY)`);
    const [p] = await db.query<{ u: boolean }>(
      `SELECT has_sequence_privilege('ccn_console', 'seq_grant_probe_id_seq', 'USAGE') AS u`);
    await db.query(`DROP TABLE seq_grant_probe`);
    expect(p!.u, 'a sequence created after 0040 is not reachable, so the next bigserial '
      + 'column will fail on INSERT with the table grant in place').toBe(true);
  });
});

describe('the policies actually bite on it', () => {
  it('sees rows with the operator claim', async () => {
    const rows = await withRole(db, 'ccn_console', operatorClaims(), (tx) =>
      tx.query(`SELECT id FROM households LIMIT 5`));
    expect(rows.length, 'the operator policy is USING (is_operator()), so the claim plus '
      + 'this role should read normally — if this is empty the adoption would break '
      + 'every screen').toBeGreaterThan(0);
  });

  it('sees nothing without it, which is the whole proof', async () => {
    /*
     * The assertion this file exists for. The same statement, the same role, no claim:
     * on the owner's connection it returns rows because `rolbypassrls` ignores the
     * policy, and under this role it must return none. If this ever passes rows, the
     * role has gained an exemption and every other test here is describing nothing.
     */
    const rows = await withRole(db, 'ccn_console', null, (tx) =>
      tx.query(`SELECT id FROM households LIMIT 5`));
    expect(rows).toHaveLength(0);

    // And the contrast, on the connection the console uses today.
    const asOwner = await db.query(`SELECT id FROM households LIMIT 5`);
    expect(asOwner.length, 'the owner sees rows with no claim at all — this is the state '
      + 'INVARIANTS.md I16 describes, and the reason this role exists')
      .toBeGreaterThan(0);
  });

  it('cannot delete a compliance record even with the operator claim', async () => {
    // The grant is checked before any policy or trigger, so this is refused for being
    // ungranted rather than for being append-only. Both would refuse it; only one of
    // them refuses it without running any of this schema's code.
    await expect(withRole(db, 'ccn_console', operatorClaims(), (tx) =>
      tx.query(`DELETE FROM disclosures WHERE false`))).rejects.toThrow(/permission denied/i);
  });

  it('can delete a session, which is what it is granted for', async () => {
    const [u] = await db.query<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('console-role@ccn.test', 'Console Role', 'operator')
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`);
    await db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, 'console-role-probe', now() + interval '1 day')`, [u!.id]);

    await withRole(db, 'ccn_console', operatorClaims(), (tx) =>
      tx.query(`DELETE FROM sessions WHERE user_id = $1`, [u!.id]));

    const [left] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM sessions WHERE user_id = $1`, [u!.id]);
    expect(left!.n, 'the console must be able to end a session: sign-out, signing in on '
      + 'another device, and revoking somebody\'s portal access all do it').toBe(0);
  });
});

describe('what the login does not buy', () => {
  /*
   * 0042's policies were justified in INVARIANTS.md partly by `ccn_console` being
   * NOLOGIN — "reachable only by the console dropping into it". Migration 0045 gives it
   * a login, so that half of the justification is gone and the remaining half has to be
   * stated accurately rather than inherited.
   *
   * This is the test that keeps it accurate: a custom GUC is settable by ANY role, so
   * `request.jwt.claims` is not a privilege boundary against whoever holds the connection
   * string. It is a boundary against a CODE PATH that does not set it — which is what
   * `lib/auth.ts` needs, since asking the database whether somebody is an operator while
   * claiming to be one is circular.
   *
   * What the login actually buys is the GRANT layer: no DELETE outside `sessions`, no
   * TRUNCATE anywhere, no CREATE in the schema. Those a claim cannot talk its way past.
   */
  it('cannot be stopped from asserting the operator claim itself', async () => {
    const rows = await withRole(db, 'ccn_console', null, async (tx) => {
      await tx.query(
        `SELECT set_config('request.jwt.claims', '{"ccn_role":"operator"}', true)`);
      return tx.query(`SELECT id FROM households LIMIT 5`);
    });
    expect(rows.length, 'if this is empty, a custom GUC has stopped being settable by an '
      + 'ordinary role, and the policy layer is worth more than this file claims — which '
      + 'is a change to write down, not a test to delete').toBeGreaterThan(0);
  });

  it('does not rely on a claim arriving with the connection, because none does',
    async () => {
    /*
     * MEASURED ON THE DEPLOYMENT, not inferred. `src/db/client.ts` sets
     * `request.jwt.claims` and `app.operator_id` as libpq startup options. Asked the
     * deployed database what it received — as the owner, on both ports, options present
     * and absent — and `current_setting` returned NULL every time, while `pg`
     * demonstrably puts the field in the startup packet
     * (`pg/lib/connection-parameters.js:151`). Supabase's connection strings point at
     * Supavisor, which does not pass `options` through. So `is_operator()` has been
     * FALSE on every statement that deployment has run, and `rolbypassrls` on the owner
     * is the only reason anything worked. PGlite sets the same GUCs with `exec`, which
     * is why this suite could not see it.
     *
     * Two fixes were tried on the database and both were refused, which is why the fix
     * is in the code instead:
     *
     *   ALTER ROLE ccn_console WITH LOGIN NOSUPERUSER NOBYPASSRLS …
     *     -> permission denied to alter role (mentioning SUPERUSER needs SUPERUSER)
     *   ALTER ROLE ccn_console SET "request.jwt.claims" = '{"ccn_role":"operator"}'
     *     -> permission denied to set parameter "request.jwt.claims"
     *
     * The second is the interesting one: `request.jwt.claims` is a placeholder GUC —
     * Postgres knows no privileges for a parameter no extension has defined — so only a
     * superuser may set one per role, and Supabase's `postgres` is not one.
     *
     * So the rule is that EVERY statement carries its own claim, which is what `withRole`
     * is. This asserts the half that can be asserted here: the role sees nothing on a
     * connection that asserts nothing, so a code path that forgets is a blank screen
     * rather than an open door. `CCN-Registry: tests/consoleHandle.test.ts` is the other
     * half — nothing may reach the raw handle without wrapping it.
     */
    const rows = await withRole(db, 'ccn_console', null, (tx) =>
      tx.query(`SELECT id FROM households LIMIT 5`));
    expect(rows, 'a claimless connection as this role must read nothing, since on the '
      + 'deployment a claimless connection is the only kind there is').toHaveLength(0);
  });

  it('is still refused what it was never granted, claim or no claim', async () => {
    // The same self-asserted claim, against the layer that does not consult it.
    await expect(withRole(db, 'ccn_console', null, async (tx) => {
      await tx.query(
        `SELECT set_config('request.jwt.claims', '{"ccn_role":"operator"}', true)`);
      return tx.query(`DELETE FROM disclosures WHERE false`);
    })).rejects.toThrow(/permission denied/i);

    await expect(withRole(db, 'ccn_console', null, async (tx) => {
      await tx.query(
        `SELECT set_config('request.jwt.claims', '{"ccn_role":"operator"}', true)`);
      return tx.query(`CREATE TABLE claim_cannot_create (id int)`);
    })).rejects.toThrow(/permission denied/i);
  });

  it('can read every view in the schema, not only every table', async () => {
    /*
     * WHAT THIS CAUGHT, one migration after it was written down. 0048 had to DROP
     * `v_unvalidated_constraint_violations` to change its function's return type, and a
     * GRANT is not part of a view's definition — it is a separate catalogue entry keyed
     * on the object, so the recreated view had no privileges at all. 0040's
     * `GRANT … ON ALL TABLES IN SCHEMA public` had covered the old one and ran long
     * before the new one existed. Eight tests failed with `permission denied for view`,
     * and on the deployment it would have been the compliance screen raising it at an
     * operator.
     *
     * So the rule, not the instance: every view this schema has, read by the role the
     * console connects as. The next view somebody recreates fails here.
     */
    const views = await db.query<{ viewname: string }>(
      `SELECT viewname FROM pg_views WHERE schemaname = 'public' ORDER BY viewname`);
    expect(views.length, 'no views at all — has one been dropped?').toBeGreaterThan(0);

    const unreadable: string[] = [];
    for (const { viewname } of views) {
      const [row] = await db.query<{ ok: boolean }>(
        `SELECT has_table_privilege('ccn_console', $1, 'SELECT') AS ok`, [viewname]);
      if (!row!.ok) unreadable.push(viewname);
    }
    expect(
      unreadable,
      'a view in this schema is not readable by ccn_console. A DROP and CREATE loses the '
      + 'grant: add `GRANT SELECT ON TABLE <view> TO ccn_console` to the migration that '
      + 'recreated it.',
    ).toEqual([]);
  });
});
