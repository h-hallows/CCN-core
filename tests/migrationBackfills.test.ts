/**
 * A migration's backfill must be able to run on a database that has rows in it.
 *
 * WHAT WENT WRONG, TWICE. 0027 added `disclosures.for_provider_id` and backfilled it
 * from the timeline. 0033 added `timeline_entries.authored_by_role` and backfilled it
 * from `author`. Both tables carry a row-level BEFORE UPDATE trigger that refuses the
 * statement outright — `disclosure_guard` is an allow-list of six delivery fields, and
 * `trg_tl_append_only` is `deny_mutation()`, the oldest guard in the schema. So neither
 * backfill could run.
 *
 * AND EVERY DATABASE PASSED, because a row-level trigger on zero rows never fires.
 * PGlite is fresh every run. CI's `postgres:16` service is fresh every run. The Supabase
 * database was fresh when the migrations were applied to it. The only database with any
 * history is the Docker development instance, and running the suite against that is what
 * found it — "disclosure record is immutable" raised from inside `applyMigrations`, which
 * is a sentence no test was asking for.
 *
 * What that would have cost: a replay onto a populated database. A restore from backup,
 * a second environment stood up from an existing dump, or simply applying 0027 a week
 * later than the rest of its batch. The backfill is the part of a migration that exists
 * for exactly that case, so a backfill that only works on an empty database is a
 * backfill that only works where it is not needed.
 *
 * SO THE RULE, READ OFF THE CATALOGUE RATHER THAN A LIST. Every UPDATE or DELETE in a
 * migration, against a table that carries a row-level BEFORE UPDATE/DELETE trigger, must
 * sit inside an `ALTER TABLE … DISABLE TRIGGER` / `ENABLE TRIGGER` pair for that
 * trigger. 0027's second backfill already did this correctly, 75 lines below the one that
 * did not, which is what makes the shape worth asserting rather than remembering.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import { MIGRATION_NAMES } from '../src/db/migrationNames';

const DIR = join(import.meta.dirname, '..', 'migrations');

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

/**
 * The statements the migration itself runs. Comments stripped, and function bodies with
 * them.
 *
 * FUNCTION BODIES ARE A DIFFERENT QUESTION, and the first run of this test said so:
 * 0014's `unpublish_on_revoked_consent` contains `UPDATE testimonials SET published =
 * false`, which is not a backfill. It is the rule itself — withdrawing a consent
 * unpublishes what it consented to — and it runs at the moment somebody revokes, with
 * `trg_testimonial_live_consent` armed on purpose, because that guard is about a NEW
 * publication on a revoked consent and has no quarrel with an unpublication.
 *
 * `DO $$ … $$` is NOT stripped. A DO block runs when the migration runs, which makes
 * anything inside it exactly the kind of statement this test is about — 0034's column
 * REVOKE and re-GRANT is one.
 */
function sql(name: string): string {
  return readFileSync(join(DIR, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '')
    .replace(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION[\s\S]*?\$\$[\s\S]*?\$\$/gi, '');
}

describe('a backfill can run on a database that is not empty', () => {
  let guards: Map<string, Set<string>>;

  beforeAll(async () => {
    /*
     * Row-level, BEFORE, firing on UPDATE or DELETE. `tgtype` is a bitmask: 1 is
     * FOR EACH ROW, 2 is BEFORE, 8 is DELETE and 16 is UPDATE. Statement-level TRUNCATE
     * guards (0031) are a different question and are asserted by their own test.
     */
    const rows = await db.query<{ table_name: string; trigger_name: string }>(
      `SELECT c.relname AS table_name, t.tgname AS trigger_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE NOT t.tgisinternal
          AND n.nspname = current_schema()
          AND (t.tgtype & 1) = 1
          AND (t.tgtype & 2) = 2
          AND (t.tgtype & 24) <> 0`);
    guards = new Map();
    for (const r of rows) {
      const set = guards.get(r.table_name) ?? new Set();
      set.add(r.trigger_name);
      guards.set(r.table_name, set);
    }
  });

  it('strips function bodies and keeps DO blocks, which is the line that matters', () => {
    // 0014's rule lives in a function and must not be read as a backfill; 0034's
    // REVOKE/GRANT lives in a DO block and must be.
    expect(sql('0014_constrain_the_remaining_writes.sql'))
      .not.toMatch(/UPDATE testimonials/);
    expect(sql('0034_the_door_code_travels_with_live_work.sql')).toMatch(/REVOKE SELECT/);
  });

  it('found the guards to check against, so an empty catalogue is not a pass', () => {
    expect(guards.size, 'no row-level BEFORE UPDATE/DELETE triggers found at all')
      .toBeGreaterThan(5);
    expect(guards.get('disclosures')).toContain('trg_disclosure_guard');
    expect(guards.get('timeline_entries')).toContain('trg_tl_append_only');
  });

  it('brackets every mutating backfill in a stand-down of that table\'s guard', () => {
    const offenders: string[] = [];

    for (const name of MIGRATION_NAMES) {
      const text = sql(name);
      /*
       * Walked in order rather than matched, because the question is about STATE: which
       * guards are standing at the moment a statement runs. A file may disable a trigger
       * for one statement and re-enable it before the next.
       */
      const standing = new Set<string>();
      const token = /ALTER\s+TABLE\s+(\w+)\s+(DISABLE|ENABLE)\s+TRIGGER\s+(\w+)|(UPDATE|DELETE\s+FROM)\s+(\w+)/gi;

      for (const m of text.matchAll(token)) {
        if (m[1]) {
          const key = `${m[1].toLowerCase()}.${m[3]!.toLowerCase()}`;
          if (m[2]!.toUpperCase() === 'DISABLE') standing.add(key);
          else standing.delete(key);
          continue;
        }
        const table = m[5]!.toLowerCase();
        const triggers = guards.get(table);
        if (!triggers) continue;
        const live = [...triggers].filter((t) => !standing.has(`${table}.${t.toLowerCase()}`));
        if (live.length > 0) {
          offenders.push(`${name}: ${m[4]!.toUpperCase()} ${table} with ${live.join(', ')} still armed`);
        }
      }
    }

    expect(
      offenders,
      'A row-level BEFORE UPDATE/DELETE trigger on zero rows never fires, so this '
      + 'statement passes on every fresh database and is refused on any database with '
      + 'history in it — which is the only kind a backfill is for. Stand the guard down '
      + 'around it: ALTER TABLE x DISABLE TRIGGER t; … ; ALTER TABLE x ENABLE TRIGGER t;',
    ).toEqual([]);
  });

  it('notices a statement that is not bracketed, so the walk is not vacuous', () => {
    /*
     * The detector, planted. Without this the test above passes identically whether it
     * is reading state correctly or matching nothing at all — and "nothing at all" is
     * how it would read if a later migration spelled `UPDATE  disclosures` with two
     * spaces, or if `MIGRATION_NAMES` fell out of step with the directory.
     */
    const planted = `
      UPDATE disclosures SET for_provider_id = NULL;
      ALTER TABLE disclosures DISABLE TRIGGER trg_disclosure_guard;
      UPDATE disclosures SET for_provider_id = NULL;
      ALTER TABLE disclosures ENABLE TRIGGER trg_disclosure_guard;
      DELETE FROM timeline_entries;
    `;
    const standing = new Set<string>();
    const found: string[] = [];
    const token = /ALTER\s+TABLE\s+(\w+)\s+(DISABLE|ENABLE)\s+TRIGGER\s+(\w+)|(UPDATE|DELETE\s+FROM)\s+(\w+)/gi;
    for (const m of planted.matchAll(token)) {
      if (m[1]) {
        const key = `${m[1].toLowerCase()}.${m[3]!.toLowerCase()}`;
        if (m[2]!.toUpperCase() === 'DISABLE') standing.add(key); else standing.delete(key);
        continue;
      }
      const table = m[5]!.toLowerCase();
      const triggers = guards.get(table);
      if (!triggers) continue;
      if ([...triggers].some((t) => !standing.has(`${table}.${t.toLowerCase()}`))) {
        found.push(`${m[4]!.toUpperCase()} ${table}`);
      }
    }
    // The first UPDATE and the DELETE; not the one between the DISABLE and the ENABLE.
    expect(found).toEqual(['UPDATE disclosures', 'DELETE FROM timeline_entries']);
  });
});
