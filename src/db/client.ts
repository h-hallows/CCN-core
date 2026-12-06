/**
 * Database client.
 *
 * Two drivers, same schema:
 *  - DATABASE_URL set   -> node-postgres against a real Postgres 16 (`npm run db:up`,
 *                          or Supabase/RDS in deployment).
 *  - DATABASE_URL unset -> embedded PGlite (WASM Postgres 16) at ./.pglite, so the
 *                          invariant triggers in migration 0001 can be exercised with
 *                          no server installed. Tests always use an in-memory PGlite.
 *                          A production build refuses this fallback outright — see
 *                          lib/env.ts for why.
 *
 * Either way the connection sets `app.operator_id`, which is what the RLS policies in
 * migration 0001 check.
 */
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { resolveDatabaseConfig, resolveMigrationConfig } from '../env';
import type { DatabaseConfig } from '../env';
import * as schema from '../schema';

export type Database = ReturnType<typeof drizzlePg<typeof schema>> | ReturnType<typeof drizzlePglite<typeof schema>>;

/**
 * A driver-agnostic handle.
 *  - `db`    Drizzle, for typed application queries.
 *  - `exec`  multi-statement SQL, for migrations.
 *  - `query` a single parameterised statement returning rows, for the few places where
 *            hand-written SQL is clearer than the query builder.
 */
export interface DbHandle {
  db: Database;
  exec(sql: string): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /**
   * Run `fn` inside one transaction on one connection, committing on return and rolling
   * back on throw. The referral transaction (I3) depends on this: issuing BEGIN and the
   * inserts as separate pool queries can land on different connections, which would
   * leave a referral committed without its disclosure.
   */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  driver: 'postgres' | 'pglite';
}

/** A single connection inside a transaction. */
export interface Tx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

const OPERATOR_ID = 'operator';
const OPERATOR_SETTING = `SET app.operator_id = '${OPERATOR_ID}'`;

/**
 * The claims the RLS policies in migration 0003 read.
 *
 * `request.jwt.claims` is the GUC Supabase's own auth.jwt() reads, so the same policies
 * are enforced identically here, on a local Docker Postgres and on Supabase. A
 * connection that sets nothing matches no policy and sees no rows, which is the correct
 * default for a database holding health-adjacent information about private individuals.
 *
 * No spaces: this is passed as a libpq startup option, where a space would need
 * escaping. Keep it that way.
 */
export interface Claims {
  ccn_role: 'operator' | 'household' | 'provider' | 'partner';
  ccn_user_id?: string;
  ccn_household_id?: string;
  ccn_provider_id?: string;
}

export const OPERATOR_CLAIMS: Claims = { ccn_role: 'operator' };

/**
 * A BARE `SET`, WHICH ON A POOL OUTLIVES THE REQUEST.
 *
 * This was exported as `claimsSetting`, which read like the ordinary way to set a claim.
 * It is not: `SET` without `LOCAL` lasts for the life of the connection, so a claim set
 * this way reaches whatever runs next on it — and a leaked operator claim turns the next
 * household into an operator and makes every policy assertion after it pass.
 *
 * Renamed rather than deleted because the one legitimate caller is below: the embedded
 * PGlite handle has a single connection with nothing else on it, and no startup options
 * to pass instead. `withRole()` in ./withRole.ts is the documented path for everything
 * else, and `tests/rls.test.ts` asserts that nothing but this file reaches for this.
 */
export function UNSAFE_claimsSettingPersistsOnPool(claims: Claims): string {
  return `SET request.jwt.claims = '${JSON.stringify(claims).replace(/'/g, "''")}'`;
}

let cached: Promise<DbHandle> | null = null;

export function getDb(): Promise<DbHandle> {
  cached ??= connect();
  return cached;
}

async function connect(): Promise<DbHandle> {
  // Throws rather than falling back to an embedded database in production. See lib/env.ts.
  return open(resolveDatabaseConfig(process.env));
}

function open(config: DatabaseConfig): Promise<DbHandle> {
  return config.driver === 'postgres'
    ? connectPostgres(config.url)
    : connectPglite(process.env.PGLITE_DIR ?? './.pglite');
}

/**
 * A fresh, uncached handle for migrations and seeding, over DIRECT_URL when one is set.
 * A pooled connection cannot run migration 0001's CREATE TYPE / FUNCTION / TRIGGER
 * statements, so this never shares the application's pool.
 */
export function openMigrationDb(): Promise<DbHandle> {
  return open(resolveMigrationConfig(process.env));
}

/**
 * Whether to verify TLS, and the answer is yes for anything that is not this machine.
 *
 * THIS USED TO BE `/\bsslmode=require\b/.test(connectionString) ? … : undefined`, which
 * reads as "honour what the connection string asks for" and is not what it does. With no
 * `sslmode` in the string, `ssl` is `undefined`, and `pg` then falls through to
 * `defaults.ssl`, which is **false** — so a connection string copied from the Supabase
 * dashboard without `?sslmode=require` sends household health records, door codes and
 * session token hashes across the public internet in cleartext. `.env.example` asks for
 * the parameter, which is advice, and `resolveDatabaseConfig` accepts any non-empty
 * string, so nothing checked. The `NODE_EXTRA_CA_CERTS` root-CA handling in both apps
 * only engages once TLS is already on, so it could not rescue this either.
 *
 * Deciding from the HOST rather than from the query string means a deployer cannot forget
 * it. Local hosts keep plain TCP, because a Docker Postgres on loopback has no
 * certificate and requiring one would break every development database.
 *
 * Exported for `tests/tls.test.ts`, which is the only reason it is not inline.
 */
export function sslFor(connectionString: string): { rejectUnauthorized: true } | undefined {
  let host: string;
  try { host = new URL(connectionString).hostname; } catch { return { rejectUnauthorized: true }; }
  const local = /^(localhost|127(?:\.\d+){3}|\[::1\]|::1|0\.0\.0\.0)$/.test(host)
    || host.endsWith('.localhost') || host.endsWith('.local');
  // An unparseable or empty host gets TLS: the failure mode of requiring it where it is
  // not needed is a loud connection error, and of the reverse is a silent wiretap.
  return local ? undefined : { rejectUnauthorized: true };
}

async function connectPostgres(connectionString: string): Promise<DbHandle> {
  const { Pool } = await import('pg');
  const pool = new Pool({
    connectionString,
    ssl: sslFor(connectionString),
    max: 8,
    // The RLS policies in migration 0001 check app.operator_id. Setting it as a startup
    // parameter means the connection is never usable without it. Doing the same from a
    // `connect` event handler races the first real query on that connection, because the
    // handler cannot be awaited.
    options: `-c app.operator_id=${OPERATOR_ID} -c request.jwt.claims=${JSON.stringify(OPERATOR_CLAIMS)}`,
  });
  return {
    db: drizzlePg(pool, { schema }),
    exec: async (sql) => void (await pool.query(sql)),
    query: async (sql, params) => (await pool.query(sql, params as never)).rows,
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({
          query: async (sql, params) => (await client.query(sql, params as never)).rows as never,
        });
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
    driver: 'postgres',
  };
}

async function connectPglite(dataDir: string | undefined): Promise<DbHandle> {
  const { PGlite } = await import('@electric-sql/pglite');
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  await client.exec(
    `${OPERATOR_SETTING}; ${UNSAFE_claimsSettingPersistsOnPool(OPERATOR_CLAIMS)};`,
  );
  return {
    db: drizzlePglite(client, { schema }),
    exec: (sql) => client.exec(sql).then(() => undefined),
    query: async (sql, params) => (await client.query(sql, params as never)).rows as never,
    transaction: (fn) =>
      client.transaction(async (tx) =>
        fn({ query: async (sql, params) => (await tx.query(sql, params as never)).rows as never }),
      ) as Promise<never>,
    close: () => client.close(),
    driver: 'pglite',
  };
}

/** A fresh, isolated, in-memory database with migrations applied. Tests only. */
export async function createTestDb(): Promise<DbHandle> {
  const handle = await connectPglite(undefined);
  const { applyMigrations } = await import('./migrate');
  await applyMigrations(handle, { quiet: true });
  return handle;
}
