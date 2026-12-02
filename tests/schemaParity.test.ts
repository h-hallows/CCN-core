/**
 * The Drizzle schema and the migrations must describe the same database.
 *
 * They are maintained separately on purpose — migrations are hand-written SQL because
 * drizzle-kit cannot generate the triggers that carry I3, I4 and I11, and the append-only
 * guards. That separation is the right trade, but it means the two can drift: a table
 * added in SQL and forgotten in the schema is invisible to every consumer until someone
 * needs it, and a table in the schema with no migration is a query that fails in
 * production and nowhere else.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import type { DbHandle } from '../src/db/client';
import * as schema from '../src/schema';
import { seededDb } from '../src/testing/db';

let db: DbHandle;

beforeAll(async () => { db = await seededDb(); });

/** Every table the Drizzle schema declares. The module also exports enums and types. */
function declared(): PgTable[] {
  return Object.values(schema).filter((v) => is(v, PgTable)) as PgTable[];
}

function declaredTables(): string[] {
  return declared().map((t) => getTableName(t)).sort();
}

async function migratedTables(): Promise<string[]> {
  const rows = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema()
        AND table_type = 'BASE TABLE'
        AND table_name <> '_migrations'
      ORDER BY table_name`,
  );
  return rows.map((r) => r.table_name);
}

describe('schema and migrations describe the same database', () => {
  it('declares every table the migrations create', async () => {
    const missing = (await migratedTables()).filter((t) => !declaredTables().includes(t));
    expect(missing, `migrated but not declared: ${missing.join(', ')}`).toEqual([]);
  });

  it('declares no table the migrations do not create', async () => {
    const migrated = await migratedTables();
    const extra = declaredTables().filter((t) => !migrated.includes(t));
    expect(extra, `declared but never migrated: ${extra.join(', ')}`).toEqual([]);
  });

  it('declares every column, with no invented ones', async () => {
    const rows = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name <> '_migrations'`,
    );
    const migrated = new Map<string, Set<string>>();
    for (const r of rows) {
      const set = migrated.get(r.table_name) ?? new Set();
      set.add(r.column_name);
      migrated.set(r.table_name, set);
    }

    const problems: string[] = [];
    for (const table of declared()) {
      const name = getTableName(table);
      const actual = migrated.get(name);
      if (!actual) continue;                       // covered by the test above
      const columns = Object.values(getTableColumns(table)).map((c) => c.name);

      for (const col of columns) {
        if (!actual.has(col)) problems.push(`${name}.${col} declared but not migrated`);
      }
      for (const col of actual) {
        if (!columns.includes(col)) problems.push(`${name}.${col} migrated but not declared`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});


/**
 * The seed must not itself violate a constraint nobody has validated.
 *
 * Five CHECK constraints are NOT VALID — deliberately, because the rows already in the
 * table are the drift and the constraint is about what may be written from here on.
 * `v_unvalidated_constraint_violations` (migration 0037) is the queue of rows that stop
 * each one being validated.
 *
 * Here rather than in invariants.test.ts, because that file's I3 fixture deliberately
 * writes a row that predates 0027 and the claim would be order-dependent. This file
 * reads the schema and writes nothing.
 */
describe('the VALIDATE CONSTRAINT queue opens empty', () => {
  it('reports no violating rows on a freshly seeded database', async () => {
    // A queue that opens with work in it that nobody can act on is a screen an operator
    // learns to ignore, and then the real entry arrives into a list already being
    // ignored.
    const rows = await db.query<{ constraint_name: string; violating_rows: string }>(
      `SELECT constraint_name, violating_rows::text AS violating_rows
         FROM v_unvalidated_constraint_violations
        WHERE violating_rows > 0`);
    expect(
      rows.map((r) => `${r.constraint_name}: ${r.violating_rows}`),
      'the seed violates a NOT VALID constraint',
    ).toEqual([]);
  });

  it('has something to report on, so this is not passing on an empty view', async () => {
    // The other half, and the reason the test above is not vacuous: an empty view and a
    // clean database look identical from there.
    const all = await db.query(`SELECT 1 FROM v_unvalidated_constraint_violations`);
    expect(all.length, 'the view lists no constraints at all').toBeGreaterThan(0);
  });
});
