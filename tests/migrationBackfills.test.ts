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

/**
 * Every mutating statement in one migration that runs with a guard armed.
 *
 * ONE COPY. The planted cases below used to re-implement this walk inline, so the
 * detector was being checked against a second copy of itself written on the same
 * afternoon — the exact shape `CCN-external: tests/statutory.test.ts` had to be rescued
 * from. They call this now, so a change to the walk is a change to what the planted
 * cases prove.
 *
 * Walked in order rather than matched, because the question is about STATE: which guards
 * are standing at the moment a statement runs. A file may disable a trigger for one
 * statement and re-enable it before the next.
 *
 * `guards` is the set in force WHEN THIS FILE RUNS, not the set in the finished schema.
 * The sweep below threads it through the sequence, which it has to: migration 0043
 * backfills `households` and 0044 adds a guard to that table, so judging 0043 against
 * the finished schema flagged a statement that ran years of migrations before the
 * trigger it was accused of ignoring. The fix it demanded was impossible — you cannot
 * disable a trigger that does not exist yet — which is the same false positive the
 * within-file case produced, one level up.
 */
function unbracketed(
  text: string,
  guards: Map<string, Set<string>>,
): { op: string; table: string; live: string[] }[] {
  const found: { op: string; table: string; live: string[] }[] = [];
  const standing = new Set<string>();

  /*
   * A trigger this file CREATES is not armed for the statements above its CREATE.
   * `guards` is read from the finished schema, so without this the file that introduces
   * a guard is judged as though it had always had one — and the fix it would demand is
   * impossible, because `DISABLE TRIGGER` on a trigger that does not exist yet is an
   * error. 0041 is the first migration to add a guard to a table it also backfills,
   * which is how this came up.
   *
   * It loosens the rule in one direction only: before the CREATE, not after. A backfill
   * placed AFTER its own CREATE TRIGGER still has to bracket — the case 0027 got wrong —
   * and both halves are planted below.
   */
  const notYetCreated = new Set<string>();
  for (const c of text.matchAll(/CREATE\s+TRIGGER\s+(\w+)[\s\S]*?\bON\s+(\w+)/gi)) {
    notYetCreated.add(`${c[2]!.toLowerCase()}.${c[1]!.toLowerCase()}`);
  }

  const token = /ALTER\s+TABLE\s+(\w+)\s+(DISABLE|ENABLE)\s+TRIGGER\s+(\w+)|(UPDATE|DELETE\s+FROM)\s+(\w+)|CREATE\s+TRIGGER\s+(\w+)[\s\S]*?\bON\s+(\w+)/gi;

  for (const m of text.matchAll(token)) {
    if (m[1]) {
      const key = `${m[1].toLowerCase()}.${m[3]!.toLowerCase()}`;
      if (m[2]!.toUpperCase() === 'DISABLE') standing.add(key);
      else standing.delete(key);
      continue;
    }
    if (m[6]) {
      notYetCreated.delete(`${m[7]!.toLowerCase()}.${m[6]!.toLowerCase()}`);
      continue;
    }
    const table = m[5]!.toLowerCase();
    const triggers = guards.get(table);
    if (!triggers) continue;
    const live = [...triggers].filter((t) => {
      const key = `${table}.${t.toLowerCase()}`;
      return !standing.has(key) && !notYetCreated.has(key);
    });
    if (live.length > 0) found.push({ op: m[4]!.toUpperCase(), table, live });
  }
  return found;
}

  it('brackets every mutating backfill in a stand-down of that table\'s guard', () => {
    const offenders: string[] = [];

    /*
     * The guards in force at each point in the sequence, built up as the migrations are
     * walked. A trigger counts from the file that creates it and stops counting if a
     * later file drops it; only triggers that are guards in the finished schema are
     * tracked, so a trigger created and replaced with a different shape does not linger.
     */
    const inForce = new Map<string, Set<string>>();
    const arm = (table: string, trigger: string) => {
      if (!guards.get(table)?.has(trigger)) return;
      if (!inForce.has(table)) inForce.set(table, new Set());
      inForce.get(table)!.add(trigger);
    };

    for (const name of MIGRATION_NAMES) {
      const text = sql(name);
      for (const f of unbracketed(text, inForce)) {
        offenders.push(`${name}: ${f.op} ${f.table} with ${f.live.join(', ')} still armed`);
      }
      for (const c of text.matchAll(/CREATE\s+TRIGGER\s+(\w+)[\s\S]*?\bON\s+(\w+)/gi)) {
        arm(c[2]!.toLowerCase(), c[1]!);
      }
      for (const d of text.matchAll(/DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(\w+)\s+ON\s+(\w+)/gi)) {
        inForce.get(d[2]!.toLowerCase())?.delete(d[1]!);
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
     * The detector, planted. Without this the sweep above passes identically whether it
     * is reading state correctly or matching nothing at all — and "nothing at all" is
     * how it would read if a later migration spelled `UPDATE  disclosures` with two
     * spaces, or if `MIGRATION_NAMES` fell out of step with the directory.
     */
    const found = unbracketed(`
      UPDATE disclosures SET for_provider_id = NULL;
      ALTER TABLE disclosures DISABLE TRIGGER trg_disclosure_guard;
      UPDATE disclosures SET for_provider_id = NULL;
      ALTER TABLE disclosures ENABLE TRIGGER trg_disclosure_guard;
      DELETE FROM timeline_entries;
    `, guards);
    // The first UPDATE and the DELETE; not the one between the DISABLE and the ENABLE.
    expect(found.map((f) => `${f.op} ${f.table}`))
      .toEqual(['UPDATE disclosures', 'DELETE FROM timeline_entries']);
  });

  it('does not judge a migration by a guard a later one adds', () => {
    /*
     * The cross-file case, pinned by name because it is the one that produced a false
     * positive the day 0044 was written. 0043 backfills `households`; 0044 puts a
     * BEFORE UPDATE guard on that table. At 0043's turn in the sequence the trigger does
     * not exist, so there is nothing to stand down and nothing to report.
     */
    const backfill = MIGRATION_NAMES.find((n) => n.startsWith('0043_'))!;
    const guardFile = MIGRATION_NAMES.find((n) => n.startsWith('0044_'))!;
    expect(sql(backfill)).toMatch(/UPDATE\s+households/i);
    expect(sql(guardFile)).toMatch(/CREATE TRIGGER[\s\S]*BEFORE UPDATE[\s\S]*ON households/i);
    expect(guards.get('households'), 'households should be guarded in the finished schema')
      .toContain('trg_physician_under_live_nursing');

    // Judged against the guards in force at ITS turn — none on households — it is clean.
    expect(unbracketed(sql(backfill), new Map())).toEqual([]);
  });

  it('allows a backfill that runs before the guard is created', () => {
    // 0041's shape, and the reason the walk had to learn about CREATE TRIGGER at all.
    expect(unbracketed(`
      ALTER TABLE sessions ADD COLUMN audience session_audience;
      UPDATE sessions SET audience = 'portal';
      CREATE TRIGGER trg_session_audience
        BEFORE INSERT OR UPDATE ON sessions
        FOR EACH ROW EXECUTE FUNCTION derive_session_audience();
    `, guards)).toEqual([]);
  });

  it('still refuses a backfill that runs after the guard is created', () => {
    /*
     * The other half, and the one that matters: the loosening above must not become
     * "a file that creates a trigger may do what it likes to that table". Same two
     * statements, other order.
     */
    const found = unbracketed(`
      CREATE TRIGGER trg_session_audience
        BEFORE INSERT OR UPDATE ON sessions
        FOR EACH ROW EXECUTE FUNCTION derive_session_audience();
      UPDATE sessions SET audience = 'portal';
    `, guards);
    expect(found.map((f) => `${f.op} ${f.table}`)).toEqual(['UPDATE sessions']);
    expect(found[0]!.live).toContain('trg_session_audience');
  });
});
