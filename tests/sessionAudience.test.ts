/**
 * A session records which application minted it, and cannot claim the wrong one.
 *
 * WHAT THE BOUNDARY WAS MADE OF. `users` and `sessions` are shared by all four audiences
 * and both applications, and a session row said nothing about who issued it. What kept a
 * household's session from being an operator's was two predicates in two repositories:
 * `AND u.role = 'operator'` in CCN-Registry's `lib/auth.ts`, and
 * `if (row.role === 'operator') return null` in CCN-external's `lib/session.ts`. Each is
 * tested by its own repository and by nothing else, so relaxing either is caught in one
 * place, and a third consumer of this table would inherit neither.
 *
 * Migration 0041 puts the fact in the row and refuses a row that disagrees with it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

let n = 0;
async function userWithRole(role: string): Promise<string> {
  n += 1;
  const [u] = await db.query<{ id: string }>(
    `INSERT INTO users (email, display_name, role)
     VALUES ($1, $1, $2::user_role) RETURNING id`,
    [`audience-${role}-${n}@ccn.test`, role],
  );
  return u!.id;
}

async function mint(userId: string, audience?: string): Promise<string> {
  n += 1;
  const [s] = await db.query<{ audience: string }>(
    audience === undefined
      ? `INSERT INTO sessions (user_id, token_hash, expires_at)
         VALUES ($1, $2, now() + interval '1 day') RETURNING audience::text AS audience`
      : `INSERT INTO sessions (user_id, token_hash, expires_at, audience)
         VALUES ($1, $2, now() + interval '1 day', $3::session_audience)
         RETURNING audience::text AS audience`,
    audience === undefined ? [userId, `tok-${n}`] : [userId, `tok-${n}`, audience],
  );
  return s!.audience;
}

describe('the audience is derived, so today\'s callers keep working', () => {
  it('an operator gets a console session without asking for one', async () => {
    /*
     * The compatibility half, and the reason this migration could be applied to a
     * running deployment on its own. Neither application names the column: the console's
     * `consumeMagicLink` and the platform's `startSession` both insert three columns, and
     * a BEFORE trigger fills this one before NOT NULL is checked.
     */
    expect(await mint(await userWithRole('operator'))).toBe('console');
  });

  it('every other role gets a portal session', async () => {
    for (const role of ['household', 'provider', 'partner']) {
      expect(await mint(await userWithRole(role)), role).toBe('portal');
    }
  });

  it('accepts an audience that agrees with the role', async () => {
    expect(await mint(await userWithRole('operator'), 'console')).toBe('console');
    expect(await mint(await userWithRole('household'), 'portal')).toBe('portal');
  });
});

describe('and cannot be contradicted', () => {
  it('refuses a console session for a household', async () => {
    // The one that matters: this is a portal session being labelled as the console's.
    const id = await userWithRole('household');
    await expect(mint(id, 'console')).rejects.toThrow(
      /household user cannot hold a console session/);
  });

  it('refuses a portal session for an operator', async () => {
    const id = await userWithRole('operator');
    await expect(mint(id, 'portal')).rejects.toThrow(
      /operator user cannot hold a portal session/);
  });

  it('refuses a session for a user that does not exist', async () => {
    // The foreign key would refuse this too, afterwards. The trigger reads the role
    // first, so it has to say something sensible when there is no row to read.
    await expect(db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ('00000000-0000-0000-0000-000000000000', 'nobody', now() + interval '1 day')`,
    )).rejects.toThrow(/session needs a user that exists|foreign key/i);
  });

  it('refuses an UPDATE that changes the audience to the wrong one', async () => {
    // BEFORE INSERT OR UPDATE, not just INSERT: a row that could be relabelled later is
    // a row whose label means nothing.
    const id = await userWithRole('household');
    await mint(id);
    await expect(db.query(
      `UPDATE sessions SET audience = 'console' WHERE user_id = $1`, [id],
    )).rejects.toThrow(/cannot hold a console session/);
  });
});

describe('a role cannot change out from under a session', () => {
  it('refuses the change while sessions exist', async () => {
    /*
     * The drift the column would otherwise allow: flip a household user to operator and
     * their existing rows still say `portal`, so the row and the role disagree and the
     * trigger above never fires, because it watches `sessions` and not `users`.
     */
    const id = await userWithRole('household');
    await mint(id);
    await expect(db.query(
      `UPDATE users SET role = 'operator' WHERE id = $1`, [id],
    )).rejects.toThrow(/end them before changing the role/);
  });

  it('allows it once they are ended', async () => {
    const id = await userWithRole('household');
    await mint(id);
    await db.query(`DELETE FROM sessions WHERE user_id = $1`, [id]);
    await db.query(`UPDATE users SET role = 'operator' WHERE id = $1`, [id]);
    const [u] = await db.query<{ role: string }>(
      `SELECT role::text FROM users WHERE id = $1`, [id]);
    expect(u!.role).toBe('operator');
    // And the next session it mints is the console's, not the portal's.
    expect(await mint(id)).toBe('console');
  });

  it('leaves other columns on users alone', async () => {
    // `disabled_at` is how access is withdrawn and is written while sessions exist —
    // by operator-revoke and by revokeAccess. A guard that caught that would break both.
    const id = await userWithRole('provider');
    await mint(id);
    await db.query(`UPDATE users SET disabled_at = now() WHERE id = $1`, [id]);
    await db.query(`UPDATE users SET last_seen_at = now() WHERE id = $1`, [id]);
    const [u] = await db.query<{ disabled: string | null }>(
      `SELECT disabled_at::text AS disabled FROM users WHERE id = $1`, [id]);
    expect(u!.disabled).not.toBeNull();
  });
});

describe('the column itself', () => {
  it('is NOT NULL, and every existing row has one', async () => {
    const [bad] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM sessions WHERE audience IS NULL`);
    expect(bad!.n).toBe(0);
    const [col] = await db.query<{ is_nullable: string }>(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_name = 'sessions' AND column_name = 'audience'`);
    expect(col!.is_nullable).toBe('NO');
  });

  it('has only the two values, so a third audience is a migration', async () => {
    const vals = await db.query<{ v: string }>(
      `SELECT unnest(enum_range(NULL::session_audience))::text AS v`);
    expect(vals.map((r) => r.v).sort()).toEqual(['console', 'portal']);
  });
});
