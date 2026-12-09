/**
 * Migration 0061, and the four sweeps it stands on.
 *
 * EVERY FINDING BEHIND THIS FILE HAD THE SAME SHAPE: a rule the schema states in a
 * comment, enforced by a test that could only see one instance of it. 0034 said a
 * table-wide grant on `cases` would re-open the door codes and that `tests/rls.test.ts`
 * would fail if it happened; the assertion read `grantee = 'ccn_app'` and 0052 granted
 * to `ccn_match`, so it did not. 0040 said a trigger is a second opinion and the grant
 * is the first control, and the test beside it required UPDATE on every table including
 * `audit_log`. 0036 exists because a gate "claimed to fail closed" and did not, and
 * 0057 then wrote `WITH CHECK (x OR true)`.
 *
 * So each sweep below reads the CATALOGUE, in both directions, and asserts how many
 * things it examined. A sweep that matches nothing passes, which is the failure mode all
 * of these shared.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import { AREAS } from '../src/domain/areas';
import { SITE_EVENT_NAMES } from '../src/domain/events';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

describe('a SECURITY DEFINER function pins its search_path', () => {
  /*
   * Without `SET search_path`, a caller who can create a function or an operator in a
   * schema earlier on their own search_path can have it run as the definer. Every one of
   * these carries the clause today — this is a rule gap, not a live hole — but the gate
   * was three per-function assertions out of roughly twenty-five, so function
   * twenty-six was unpinned and nothing would have said so.
   */
  it('all of them, and says how many it looked at', async () => {
    const rows = await db.query<{ proname: string; config: string[] | null }>(
      `SELECT p.proname, p.proconfig AS config
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = current_schema() AND p.prosecdef
        ORDER BY p.proname`);

    // Non-vacuity. A wrong schema name here would return nothing and pass.
    expect(rows.length, 'no SECURITY DEFINER function was found, so this asserts nothing')
      .toBeGreaterThan(15);

    const unpinned = rows
      .filter((r) => !(r.config ?? []).some((c) => c.startsWith('search_path=')))
      .map((r) => r.proname);
    expect(unpinned, 'a SECURITY DEFINER function with no search_path runs the caller\'s '
      + 'operators and functions with the definer\'s privileges').toEqual([]);
  });

  it('and the sweep sees one that is not pinned', async () => {
    // Planted, because a sweep nobody has watched fail is a sweep that describes nothing.
    await db.query(
      `CREATE FUNCTION plant_unpinned() RETURNS integer
         LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$`);
    try {
      const rows = await db.query<{ proname: string }>(
        `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = current_schema() AND p.prosecdef
            AND NOT EXISTS (
              SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c
               WHERE c LIKE 'search_path=%')`);
      expect(rows.map((r) => r.proname)).toEqual(['plant_unpinned']);
    } finally {
      await db.query(`DROP FUNCTION plant_unpinned()`);
    }
  });
});

describe('row-level security is forced, not merely enabled', () => {
  /*
   * ENABLE binds every role except the table's owner; FORCE binds the owner too. Every
   * table FORCEs today, and the omission has happened in practice — 0002 enabled without
   * forcing and 0003 happened to notice. It buys nothing while the connecting role holds
   * `rolbypassrls` (I16), and it is the day that changes that it starts mattering.
   */
  it('on every table but the migration ledger', async () => {
    const rows = await db.query<{ relname: string; forced: boolean }>(
      `SELECT c.relname, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind = 'r'
        ORDER BY c.relname`);
    expect(rows.length, 'no table was found, so this asserts nothing').toBeGreaterThan(30);

    /*
     * `_migrations` is the one exception and it is justified: the migration runner would
     * otherwise have to impersonate an operator to record that it ran, and the table
     * holds filenames rather than anybody's data.
     */
    const unforced = rows.filter((r) => !r.forced && r.relname !== '_migrations')
      .map((r) => r.relname);
    expect(unforced, 'RLS is enabled and not forced, so the owner reads past every '
      + 'policy on this table').toEqual([]);
  });
});

describe('no policy expression is unconditionally true by accident', () => {
  /*
   * `x OR true` is `true` and the first half is dead. The intent on `site_events` was
   * right — the front door writes with no session, so there is no claim to check — but
   * it read as a predicate, and the next reader would have cited it as the control.
   * 0061 rewrote it as `WITH CHECK (true)` with the reason beside it.
   */
  it('and the ones that are say so plainly', async () => {
    const rows = await db.query<{ tablename: string; policyname: string }>(
      `SELECT tablename, policyname FROM pg_policies
        WHERE schemaname = current_schema()
          AND (coalesce(qual, '') ~* '\\yor\\s+true\\y'
            OR coalesce(with_check, '') ~* '\\yor\\s+true\\y'
            OR coalesce(qual, '') ~ 'or\\s+1\\s*=\\s*1'
            OR coalesce(with_check, '') ~ 'or\\s+1\\s*=\\s*1')`);
    expect(rows.map((r) => `${r.tablename}.${r.policyname}`),
      'a policy expression that cannot evaluate false, written as though it could. '
      + 'Write `true` and say why beside it.').toEqual([]);
  });

  it('and the anonymous insert it replaced still works', async () => {
    // The behaviour, not only the spelling: removing the dead half must not have closed
    // the front door. `site_events` is written with no claim set at all.
    await db.query(`SELECT set_config('request.jwt.claims', '', true)`);
    // The name comes from the vocabulary rather than being typed, so a rename of an
    // event does not turn this into a test of the enum.
    const rows = await db.query<{ id: string }>(
      `INSERT INTO site_events (name, path, visit)
       VALUES ($1, '/enquire', 't0061visit') RETURNING id::text`,
      [SITE_EVENT_NAMES[0]]);
    expect(rows).toHaveLength(1);
  });
});

describe('the I2 identifier sweep reads columns as well as tables', () => {
  /*
   * The table sweep in tests/invariants.test.ts is rigorous and has a planted guard.
   * There was no column equivalent, so `care_plan_text` on `cases` or `task_note` on
   * `coverage_gaps` was caught only by `ccn-lint` reading the `.sql` file — which means
   * only if the column arrived through a migration in this repository, and not if it
   * arrived through the Supabase dashboard.
   */
  const FRAGMENTS = [
    'training', 'course', 'curriculum', 'competenc', 'lesson', 'certification_program',
    'task', 'care_plan', 'careplan', 'duty', 'duties', 'checklist', 'shift_instruction',
    'work_order', 'assignment_sheet',
    'coaching', 'performance_review', 'corrective', 'discipline', 'disciplinary',
    'supervis', 'evaluation_form',
    'inventory', 'uniform', 'equipment', 'badge', 'timecard', 'timesheet', 'payroll',
  ];
  const query = `
    SELECT table_name || '.' || column_name AS hit
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (${FRAGMENTS.map((f) => `column_name LIKE '%${f}%'`).join(' OR ')})
     ORDER BY 1`;

  it('names no column implying work direction, correction or issued equipment', async () => {
    const rows = await db.query<{ hit: string }>(query);
    expect(rows.map((r) => r.hit),
      'a column named like one of these is a question for counsel, not a pattern to '
      + 'narrow. I2 is that the registry never directs a nurse\'s work.').toEqual([]);
  });

  it('and the sweep catches planted columns', async () => {
    await db.query(`CREATE TABLE plant_i2 (
      id int, care_plan_text text, task_note text, uniform_size text)`);
    try {
      const rows = await db.query<{ hit: string }>(query);
      expect(rows.map((r) => r.hit).sort()).toEqual(
        ['plant_i2.care_plan_text', 'plant_i2.task_note', 'plant_i2.uniform_size']);
    } finally {
      await db.query(`DROP TABLE plant_i2`);
    }
  });
});

describe('households.cr_area holds a place name, never the machine slug', () => {
  /*
   * `src/domain/areas.ts` calls this the worst bug shape in the system: a household
   * whose area is `santa_monica` matches no provider, ever, and an empty shortlist is a
   * legitimate answer, so nothing distinguishes the two. The detector existed and
   * guarded the provider side, justified by "a household record never holds the
   * underscored form" — a sentence nothing enforced.
   */
  async function insertArea(area: string): Promise<unknown> {
    return db.query(
      `INSERT INTO households (display_name, dm_name, cr_area) VALUES ($1, $2, $3)`,
      [`T61 ${area}`, 'T61 DM', area]);
  }

  it('refuses every slug the software generates', async () => {
    const slugs = AREAS.filter((a) => a !== 'other');
    expect(slugs.length, 'the vocabulary is empty, so this asserts nothing').toBe(9);
    for (const slug of slugs) {
      await expect(insertArea(slug), `${slug} was accepted into cr_area`)
        .rejects.toThrow(/households_cr_area_is_not_a_slug/);
    }
  });

  it('is the same list in the catalogue as in TypeScript', async () => {
    // Read out of pg_constraint rather than the migration file: the file is what was
    // written and the catalogue is what is running.
    const [row] = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'households_cr_area_is_not_a_slug'`);
    expect(row, 'the constraint is not in the catalogue').toBeDefined();
    const inSql = [...new Set(
      [...row!.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]!),
    )].sort();
    expect(inSql).toEqual(AREAS.filter((a) => a !== 'other').slice().sort());
  });

  it("permits 'other', which is a slug and also an ordinary word", async () => {
    // Deliberately absent from the list, for the same reason looksLikeUntranslatedSlug
    // excludes it: an operator might write it meaning what it says.
    await expect(insertArea('other')).resolves.toBeDefined();
  });

  it('still takes a place somebody typed, which is the point of not using an enum', async () => {
    // areas.ts is explicit that this column must not be an enum — a registry that
    // cannot record a household two streets outside its usual patch is worse than one
    // with a tidy vocabulary.
    await expect(insertArea('La Cañada')).resolves.toBeDefined();
    await expect(insertArea('Mar Vista')).resolves.toBeDefined();
  });
});

describe('the two money columns on cases now have a bound', () => {
  let caseId: string;
  beforeAll(async () => {
    const [row] = await db.query<{ id: string }>(
      `SELECT id::text FROM cases WHERE deleted_at IS NULL LIMIT 1`);
    caseId = row!.id;
  });

  it('refuses a fee percentage outside 0 to 100', async () => {
    /*
     * `feeBasisOf()` renders this figure into `assignment_log.fee_basis`, which is
     * append-only and is the § 1812.529 register — the one place § 1812.529 prohibits
     * false entries by name. A typo became a permanent entry.
     */
    for (const bad of [0, -5, 101, 250]) {
      await expect(db.query(`UPDATE cases SET fee_pct = $2 WHERE id = $1`, [caseId, bad]),
        `fee_pct ${bad} was accepted`).rejects.toThrow(/fee_pct_is_a_percentage/);
    }
    await expect(db.query(`UPDATE cases SET fee_pct = 12.5 WHERE id = $1`, [caseId]))
      .resolves.toBeDefined();
  });

  it('refuses an hourly rate that is not sayable', async () => {
    for (const bad of [0, -1, 1001]) {
      await expect(db.query(`UPDATE cases SET rate_agreed = $2 WHERE id = $1`, [caseId, bad]),
        `rate_agreed ${bad} was accepted`).rejects.toThrow(/rate_agreed_is_sayable/);
    }
    await expect(db.query(`UPDATE cases SET rate_agreed = 42 WHERE id = $1`, [caseId]))
      .resolves.toBeDefined();
  });

  it('refuses a case that ends before it starts', async () => {
    await expect(db.query(
      `UPDATE cases SET starts_on = '2026-03-10', ends_on = '2026-03-01' WHERE id = $1`,
      [caseId])).rejects.toThrow(/ends_on_is_not_before_starts_on/);
    await expect(db.query(
      `UPDATE cases SET starts_on = '2026-03-01', ends_on = '2026-03-10' WHERE id = $1`,
      [caseId])).resolves.toBeDefined();
  });

  it('leaves all three NULL-able, because a case may not have them yet', async () => {
    await expect(db.query(
      `UPDATE cases SET fee_pct = NULL, rate_agreed = NULL, ends_on = NULL WHERE id = $1`,
      [caseId])).resolves.toBeDefined();
  });
});
