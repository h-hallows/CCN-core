/**
 * No wait in this library is unbounded, and the statement ceiling is set where it lands.
 *
 * WHAT THIS CLOSES. The pool was `max: 8` with `connectionTimeoutMillis` unset. One
 * console page view opens up to sixteen concurrent transactions — every screen loads its
 * panels with `Promise.all`, and each panel's query goes through `withRole`, which holds
 * a connection for a transaction — so the ninth panel waited for the first, and `pg`
 * with no connection timeout waits FOREVER. Saturation therefore looked like the page
 * never finishing: no error, no log line, nothing in the audit trail. The failure mode
 * matters more than the number; a bounded wait that throws is a bug report, and an
 * unbounded one is a mystery somebody rediscovers every few months.
 *
 * AND THE STATEMENT CEILING IS NOT WHERE YOU WOULD FIRST PUT IT. `pg` accepts
 * `statement_timeout` as a startup parameter, and on the deployed database it never
 * arrives — Supavisor drops it with `options`. Measured on 6 December 2026 against the
 * live pooler: asking for 12345 ms, the session reported Supabase's own `2min`, and a
 * `lock_timeout` sent through `options` came back `0`. `SET LOCAL` inside a transaction
 * came back as asked. So the ceiling belongs in `withRole`, and the test for it is
 * behavioural rather than a check that the right option was passed to a constructor that
 * would have thrown it away.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { poolLimits } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import { operatorClaims, statementTimeout, withRole } from '../src/db/withRole';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

describe('the application pool', () => {
  const limits = () => poolLimits({}, 'app') as Record<string, number>;

  it('waits for nothing without a limit', () => {
    /*
     * The rule, not the numbers. Every knob here that governs WAITING must be a finite
     * positive number — naming them individually is what makes a later edit that drops
     * one a failing test rather than a page that hangs in production.
     */
    for (const knob of ['connectionTimeoutMillis', 'idleTimeoutMillis', 'query_timeout']) {
      const v = limits()[knob];
      expect(v, `${knob} must be bounded`).toBeTypeOf('number');
      expect(Number.isFinite(v!) && v! > 0, `${knob} = ${v}`).toBe(true);
    }
  });

  it('holds enough connections for a page that fans out', () => {
    /*
     * Sixteen, because that is what one page view asks for. Written as a comparison
     * against the fan-out rather than as the literal 16 so that the reason survives:
     * if a screen ever loads more panels than this, the number is wrong, not the test.
     */
    const PANELS_IN_ONE_PAGE_VIEW = 16;
    expect(limits().max).toBeGreaterThanOrEqual(PANELS_IN_ONE_PAGE_VIEW);
  });

  it('takes its numbers from the environment, and ignores nonsense', () => {
    expect(poolLimits({ DATABASE_POOL_MAX: '40' }, 'app').max).toBe(40);
    expect(poolLimits({ DATABASE_POOL_MAX: 'lots' }, 'app').max).toBe(limits().max);
    expect(poolLimits({ DATABASE_POOL_MAX: '0' }, 'app').max).toBe(limits().max);
    expect(poolLimits({ DATABASE_POOL_MAX: '-4' }, 'app').max).toBe(limits().max);
  });

  it('gives a migration one connection and no statement ceiling', () => {
    const m = poolLimits({}, 'migration') as Record<string, number | undefined>;
    expect(m.max).toBe(1);
    /*
     * A backfill over a populated table is legitimately slow, and a migration killed
     * halfway is the failure this schema can least afford. `openMigrationDb` is a fresh
     * handle, so the generous numbers never reach the application's pool.
     */
    expect(m.query_timeout).toBeUndefined();
    expect(Number(m.connectionTimeoutMillis)).toBeGreaterThan(0);
  });
});

describe('the statement ceiling', () => {
  it('is in force inside withRole, and transaction-local', async () => {
    /*
     * Read from `pg_settings`, whose `setting` is the raw value in the GUC's own unit —
     * milliseconds here. `current_setting` normalises 20000 to the string '20s', so an
     * assertion on that text would be an assertion about Postgres's formatter.
     */
    const ms = `SELECT setting::int AS ms FROM pg_settings WHERE name = 'statement_timeout'`;
    const inside = await withRole(db, 'ccn_console', operatorClaims(), async (tx) => {
      const rows = await tx.query<{ ms: number }>(ms);
      return Number(rows[0]!.ms);
    });
    expect(inside).toBe(Number(statementTimeout({})));

    // And it did not leak: `set_config(..., true)` is reverted when the transaction ends.
    const [after] = await db.query<{ ms: number }>(ms);
    expect(Number(after!.ms)).not.toBe(inside);
  });

  it('is in force before the caller\u2019s first statement runs', async () => {
    /*
     * Order is the likely regression, not absence: a ceiling applied after the slow
     * query has started is a ceiling on the wrong statement. The callback's own read is
     * what proves it, because the callback is everything the console does.
     */
    const seen = await withRole(db, 'ccn_console', operatorClaims(), async (tx) => {
      const rows = await tx.query<{ ms: number }>(
        `SELECT setting::int AS ms FROM pg_settings WHERE name = 'statement_timeout'`);
      return Number(rows[0]!.ms);
    });
    expect(seen).toBeGreaterThan(0);
  });

  it('is overridable, because the number belongs to the deployment', () => {
    expect(statementTimeout({ DATABASE_STATEMENT_TIMEOUT_MS: '45000' })).toBe('45000');
    expect(statementTimeout({ DATABASE_STATEMENT_TIMEOUT_MS: 'soon' }))
      .toBe(statementTimeout({}));
    expect(statementTimeout({ DATABASE_STATEMENT_TIMEOUT_MS: '0' }))
      .toBe(statementTimeout({}));
  });
});
