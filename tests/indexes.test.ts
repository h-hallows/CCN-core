/**
 * Every foreign key is indexed on the side that needs it.
 *
 * Postgres indexes the REFERENCED side of a foreign key because it has to; the target is
 * a primary or unique key. It indexes the referencing side not at all. That asymmetry is
 * the most reliably forgotten fact about this database, and it had been forgotten
 * twenty-three times before migration 0024 — including on `household_users.household_id`,
 * which row-level security reads per candidate row rather than once per query.
 *
 * The test exists because the gap is invisible. Nothing fails, nothing warns, and at
 * this size nothing is even slow: the whole database is a few hundred rows, so a
 * sequential scan and an index lookup are indistinguishable. It becomes visible at the
 * point where fixing it means holding a lock over a table somebody is reading.
 *
 * It asks the catalogue rather than reading the migrations, which is the only way to
 * answer the question truthfully — an index can arrive in any migration, under any name,
 * as part of a UNIQUE constraint or a composite, and a grep for CREATE INDEX would miss
 * most of those and then say the schema was fine.
 *
 * EXCUSES ARE NAMED, NOT COUNTED. `EXCUSED` is empty, and the intent is that it stays
 * that way: a rule with no exceptions is one nobody has to keep true. If a key is ever
 * added that genuinely should not be indexed — a column written once and never joined on
 * — it goes here with a reason long enough to have required thought.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';

let db: DbHandle;

beforeAll(async () => { db = await seededDb(); });

/**
 * Foreign keys whose referencing column may go unindexed, and why.
 *
 * Keyed `table.column`. Deliberately empty; see the note above.
 */
const EXCUSED: Record<string, string> = {};

interface Fk {
  table: string;
  column: string;
  refs: string;
  columns: number;
  indexed: boolean;
}

/**
 * Every foreign key, with whether some index LEADS with its referencing column.
 *
 * Leading is the test, not membership: an index on (b, a) does nothing for a lookup by
 * `a`, so counting it would pass a schema that is still scanning. `indkey[0]` is the
 * first indexed column, and a composite that happens to start with the key column counts
 * — which is correct, and is why this cannot be answered by looking for an index whose
 * name matches a convention.
 */
async function foreignKeys(): Promise<Fk[]> {
  return db.query<Fk>(
    `SELECT c.conrelid::regclass::text              AS table,
            a.attname::text                         AS column,
            c.confrelid::regclass::text             AS refs,
            array_length(c.conkey, 1)               AS columns,
            EXISTS (SELECT 1 FROM pg_index i
                     WHERE i.indrelid = c.conrelid
                       AND i.indkey[0] = k.attnum)  AS indexed
       FROM pg_constraint c
       JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON k.ord = 1
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      WHERE c.contype = 'f'
        AND c.connamespace = 'public'::regnamespace
      ORDER BY 1, 2`,
  );
}

describe('foreign keys are indexed on the referencing side', () => {
  it('finds the keys at all, so a silent empty result cannot pass this file', async () => {
    const fks = await foreignKeys();
    // Sabotage guard. Every assertion below is over this list, and a query that returned
    // nothing — a renamed catalogue column, a schema that failed to migrate — would make
    // all of them vacuously true.
    expect(fks.length).toBeGreaterThan(40);
  });

  it('leaves none of them unindexed', async () => {
    const missing = (await foreignKeys())
      .filter((f) => f.columns === 1 && !f.indexed)
      .map((f) => `${f.table}.${f.column} -> ${f.refs}`)
      .filter((k) => !(k.split(' ')[0]! in EXCUSED));

    expect(
      missing,
      'A foreign key with no index on the referencing side. Every join from the child, '
      + 'every delete of a parent, and every RLS predicate over it is a sequential scan. '
      + `Add one in a migration:\n  ${missing.join('\n  ')}`,
    ).toEqual([]);
  });

  it('has no composite foreign key quietly relying on this rule', async () => {
    /*
     * The rule above is written for single-column keys, because a composite wants an
     * index chosen rather than generated. There are none today. If one appears, it needs
     * a decision rather than this test's silence.
     */
    const composite = (await foreignKeys())
      .filter((f) => f.columns > 1)
      .map((f) => `${f.table}.${f.column} (+${f.columns - 1} more) -> ${f.refs}`);
    expect(composite).toEqual([]);
  });

  it('excuses nothing without a reason somebody had to write', () => {
    for (const [key, reason] of Object.entries(EXCUSED)) {
      expect(reason.length, `${key} is excused with too short a reason`).toBeGreaterThan(40);
    }
  });
});

/**
 * An index whose leading column the query does not constrain cannot serve that query.
 *
 * `audit_log_entity_idx` is `(entity, entity_id, at DESC)` and the audit trail joins on
 * `entity_id` alone — deliberately, because `actualEntity` and `mislabelled` exist to
 * find rows whose stored `entity` is WRONG, so constraining it would hide what the screen
 * is for. Postgres cannot skip-scan, so the § 3.8 screen was a sequential scan of the one
 * table that grows with every console READ.
 *
 * Asserted against the catalogue rather than by reading a plan, because a plan on an
 * empty PGlite picks a sequential scan whatever indexes exist — so a plan test here
 * would be a test of the fixture's size.
 */
describe('the audit trail can be served by an index', () => {
  it('has one whose leading column is the one the join constrains', async () => {
    const [idx] = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = 'audit_log'
          AND indexname = 'audit_log_entity_id_idx'`);
    expect(idx, 'audit_log has no index led by entity_id').toBeDefined();
    expect(idx!.indexdef, 'entity_id is not the leading column')
      .toMatch(/\(entity_id,\s*at DESC\)/);
    // Partial: a view entity carries entity_id IS NULL and can never match the join,
    // and those rows are a large fraction of this table.
    expect(idx!.indexdef).toMatch(/WHERE \(entity_id IS NOT NULL\)/);
  });

  it('keeps the older one, which serves a predicate this does not', async () => {
    /*
     * Not redundant, and this assertion is here so nobody "tidies" one away.
     * `integrity()` queries `entity = $1 AND entity_id IS NOT NULL`, which is exactly
     * `audit_log_entity_idx`'s prefix. Two predicates, two indexes.
     */
    const rows = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = 'audit_log'
        ORDER BY indexname`);
    const names = rows.map((r) => r.indexname);
    expect(names).toContain('audit_log_entity_idx');
    expect(names).toContain('audit_log_entity_id_idx');
  });
});

/**
 * The access paths the code's own comments assert. 0065.
 *
 * Each of these is an index a comment claims exists. That is why they are worth a test
 * of their own: a file saying "this lets the planner use the index instead of calling a
 * SECURITY DEFINER function once per row" is read as a settled question, so the index
 * being absent is worse than an index nobody wrote about — the next reader stops looking.
 *
 * Asserted from `pg_indexes` rather than from a plan, for the reason the sibling block
 * above gives: a plan on an empty PGlite picks a sequential scan whatever exists, so a
 * plan test here would be a test of the fixture's size.
 */
describe('the partial indexes 0065 adds', () => {
  async function indexdef(name: string): Promise<string | null> {
    const [row] = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = current_schema() AND indexname = $1`, [name]);
    return row?.indexdef ?? null;
  }

  it('finds the writes in the audit log without walking the reads', async () => {
    /*
     * `action <> 'read'` is a negated predicate `audit_log_at_idx (at DESC)` cannot
     * satisfy, and the ratio gets worse over time: one page view writes several read
     * rows, so entries walked per result row grows while the result set stays at 200.
     */
    const def = await indexdef('audit_log_writes_idx');
    expect(def, 'audit_log has no index over its writes').toBeTruthy();
    expect(def!, 'the partial predicate is not the query\'s')
      .toMatch(/WHERE \(action <> 'read'/);
    expect(def!, 'the order does not serve ORDER BY at DESC, id')
      .toMatch(/\(at DESC, id\)/);
  });

  it('seeks the documents a subject may see, on all three id paths', async () => {
    for (const [name, column] of [
      ['documents_household_visible_idx', 'household_id'],
      ['documents_case_visible_idx', 'case_id'],
      ['documents_provider_visible_idx', 'provider_id'],
    ] as const) {
      const def = await indexdef(name);
      expect(def, `${name} is missing`).toBeTruthy();
      // Id first, because that is the seek; uploaded_at DESC second for the ORDER BY.
      expect(def!, `${name} does not lead with ${column}`)
        .toContain(`(${column}, uploaded_at DESC)`);
      // Partial on both predicates the query and the policy state, so the index holds
      // only rows that can ever be returned.
      expect(def!, `${name} is not partial on visibility`)
        .toMatch(/WHERE \(visible_to_subject AND \(redacted_at IS NULL\)\)/);
    }
  });

  it('keeps the 0015 indexes, which answer a different question', async () => {
    /*
     * Not redundant. The console reads documents WITHOUT filtering on visibility —
     * it sees redacted rows and internal credential paper precisely because it is the
     * console — so it needs the non-partial ones. Asserted so neither set is tidied away
     * on the grounds that the other exists.
     */
    for (const name of ['documents_provider', 'documents_household', 'documents_case']) {
      expect(await indexdef(name), `${name} was dropped`).toBeTruthy();
    }
  });
});
