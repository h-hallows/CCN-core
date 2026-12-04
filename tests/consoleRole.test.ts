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
    const [role] = await db.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }>(
      `SELECT rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'ccn_console'`);
    expect(role, 'migration 0040 did not create ccn_console').toBeTruthy();
    expect(role!.rolsuper, 'a superuser is exempt from every policy').toBe(false);
    expect(role!.rolbypassrls, 'the one attribute this role exists to not have')
      .toBe(false);
    // NOLOGIN: it is reached by SET ROLE from the owner, not by a connection string of
    // its own — until somebody issues one, which is a deployment decision.
    expect(role!.rolcanlogin).toBe(false);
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
