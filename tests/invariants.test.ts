/**
 * § 7.3 — the schema half of the CI gate.
 *
 * These assertions are about the database itself: triggers, check constraints, enum
 * membership, row-level security. They live in @h-hallows/core so that no consuming app can
 * weaken them for itself. The behavioural half — the referral transaction, the shortlist
 * query layer — is in apps/registry/tests/referral.test.ts.
 *
 * These are the tests that keep a future contributor from quietly dismantling the legal
 * position. Every one maps to an invariant in /INVARIANTS.md. Do not weaken them, skip
 * them, or add an override path.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import {
  asClaims, caseIdWhere, expectDenied, expectRejection, providerIdByName, seededDb,
} from '../src/testing/db';
import { STATUTORY_VERSIONS } from '../src/domain/statutoryVersions';

let db: DbHandle;

beforeAll(async () => { db = await seededDb(); });

describe('I3 — no referral without a disclosure', () => {
  it('rejects a referral row with no disclosure_id', async () => {
    const caseId = await caseIdWhere(db, `c.status = 'active'`);
    const providerId = await providerIdByName(db, 'Imelda Santoyo');
    await expectRejection(
      () => db.query(
        `INSERT INTO referrals (case_id, provider_id, referred_by) VALUES ($1,$2,'test')`,
        [caseId, providerId],
      ),
      // 0028's trigger speaks first, since a BEFORE INSERT trigger runs ahead of the
      // column constraints. Either refusal names the missing disclosure.
      /disclosure_id|not-null|null value|must cite the disclosure/i,
    );
  });

  /*
   * The foreign key proved a disclosure row existed. It never proved the row was this
   * case's, or about this provider — so one disclosure could back every referral in
   * the table across unrelated households, and the register would read as compliant
   * under audit. The correct pairing lived in one function in one repository.
   *
   * These insert directly, which is the point: the trigger has to hold where the
   * application is not.
   */
  async function referrableCase(
    label: string,
    providerName: string,
  ): Promise<{ caseId: string; providerId: string; disclosureId: string }> {
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area,
                               physician_name)
       VALUES ($1, 'Fixture DM', 'Daughter', 'Brentwood', 'Dr Fixture') RETURNING id`,
      [label],
    );
    const [c] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'companion', 'routine', 'referred') RETURNING id`, [h!.id],
    );
    const providerId = await providerIdByName(db, providerName);
    const [tl] = await db.query<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'operator', 'fixture', $2) RETURNING id`,
      [c!.id, providerId],
    );
    const [d] = await db.query<{ id: string }>(
      `INSERT INTO disclosures
         (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
          for_provider_id)
       VALUES ($1, $2, 'Fixture DM', 'operator', 'phone', (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, $3)
       RETURNING id`,
      [c!.id, tl!.id, providerId],
    );
    return { caseId: c!.id, providerId, disclosureId: d!.id };
  }

  it('rejects a referral citing another case\'s disclosure', async () => {
    const mine = await referrableCase('I3 fixture — mine', 'Jean Mbeki');
    const theirs = await referrableCase('I3 fixture — theirs', 'Jean Mbeki');
    await expectRejection(
      () => db.query(
        `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by)
         VALUES ($1,$2,$3,'test')`,
        [mine.caseId, mine.providerId, theirs.disclosureId],
      ),
      /recorded for a different case/i,
    );
  });

  it('rejects a referral of someone the disclosure was not about', async () => {
    const f = await referrableCase('I3 fixture — wrong person', 'Jean Mbeki');
    const other = await providerIdByName(db, 'Harriet Soon');
    await expectRejection(
      () => db.query(
        `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by)
         VALUES ($1,$2,$3,'test')`,
        [f.caseId, other, f.disclosureId],
      ),
      /recorded for a different provider/i,
    );
  });

  it('rejects a referral citing a disclosure with no subject recorded', async () => {
    /*
     * The shape of a row that predates 0027. Its backfill repairs what it can from the
     * timeline entry and leaves the rest for the NOT VALID check to report, so rows
     * like this exist in any database with history.
     *
     * Producing one means standing down the three controls that now prevent it — the
     * derivation trigger, the immutability guard and the NOT VALID check — which is a
     * fair description of what "predates them" means. All three are restored in
     * `finally`, because a leaked DISABLE TRIGGER makes every later test in the file
     * pass for the wrong reason, and did once while this was being written.
     */
    const f = await referrableCase('I3 fixture — subjectless', 'Jean Mbeki');
    try {
      await db.exec(`
        ALTER TABLE disclosures DISABLE TRIGGER trg_disclosure_guard;
        ALTER TABLE disclosures DROP CONSTRAINT disclosures_name_their_provider;
      `);
      await db.query(
        `UPDATE disclosures SET for_provider_id = NULL WHERE id = $1`, [f.disclosureId],
      );
    } finally {
      await db.exec(`
        ALTER TABLE disclosures
          ADD CONSTRAINT disclosures_name_their_provider
            CHECK (for_provider_id IS NOT NULL) NOT VALID;
        ALTER TABLE disclosures ENABLE TRIGGER trg_disclosure_guard;
      `);
    }

    await expectRejection(
      () => db.query(
        `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by)
         VALUES ($1,$2,$3,'test')`,
        [f.caseId, f.providerId, f.disclosureId],
      ),
      /does not record which provider/i,
    );
  });

  it('accepts the referral the disclosure was actually given for', async () => {
    const f = await referrableCase('I3 fixture — happy path', 'Jean Mbeki');
    const [ref] = await db.query<{ id: string }>(
      `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by)
       VALUES ($1,$2,$3,'test') RETURNING id`,
      [f.caseId, f.providerId, f.disclosureId],
    );
    expect(ref?.id).toBeTruthy();
  });
});

describe('I11 — a skilled case cannot be referred without an ordering physician', () => {

  it('rejects the status transition at the database, even bypassing the application', async () => {
    const caseId = await caseIdWhere(
      db, `c.care = 'hospice_support' AND h.physician_name IS NULL`,
    );
    await expectRejection(
      () => db.query(`UPDATE cases SET status = 'referred' WHERE id = $1`, [caseId]),
      /no ordering physician/i,
    );
  });

  it('still allows a skilled case with no physician to be edited, so the gap can be filled', async () => {
    const caseId = await caseIdWhere(
      db, `c.care = 'hospice_support' AND h.physician_name IS NULL`,
    );
    await db.query(`UPDATE cases SET hours_per_week = 48 WHERE id = $1`, [caseId]);
    const [row] = await db.query<{ hours_per_week: number }>(
      `SELECT hours_per_week FROM cases WHERE id = $1`, [caseId],
    );
    expect(row!.hours_per_week).toBe(48);
  });
});

describe('append-only compliance record', () => {
  it('UPDATE on timeline_entries raises', async () => {
    await expectRejection(
      () => db.query(`UPDATE timeline_entries SET body = 'rewritten'`),
      /append-only/i,
    );
  });

  it('DELETE on timeline_entries raises', async () => {
    await expectRejection(() => db.query(`DELETE FROM timeline_entries`), /append-only/i);
  });

  it('DELETE on disclosures raises', async () => {
    await expectRejection(
      () => db.query(`DELETE FROM disclosures`),
      /permanent records and cannot be deleted/i,
    );
  });

  it('UPDATE disclosures SET disclosed_to raises', async () => {
    await expectRejection(
      () => db.query(`UPDATE disclosures SET disclosed_to = 'someone else'`),
      /immutable/i,
    );
  });

  it('UPDATE disclosures SET written_sent_on succeeds', async () => {
    const [row] = await db.query<{ id: string }>(
      `SELECT id FROM disclosures WHERE written_sent_on IS NULL LIMIT 1`,
    );
    expect(row).toBeDefined();
    await db.query(
      `UPDATE disclosures SET written_sent_on = (now() AT TIME ZONE 'America/Los_Angeles')::date, written_method = 'post'
        WHERE id = $1`,
      [row!.id],
    );
    const [after] = await db.query<{ written_method: string }>(
      `SELECT written_method FROM disclosures WHERE id = $1`, [row!.id],
    );
    expect(after!.written_method).toBe('post');
  });

  it('DELETE on referrals raises', async () => {
    await expectRejection(() => db.query(`DELETE FROM referrals`), /append-only/i);
  });

  it('a referral cannot be reassigned to another provider after the fact', async () => {
    await expectRejection(
      () => db.query(
        `UPDATE referrals SET provider_id = (SELECT id FROM providers ORDER BY id LIMIT 1)`,
      ),
      /immutable/i,
    );
  });

  it('DELETE on audit_log raises', async () => {
    // Write a row first. These are row-level triggers, so a DELETE that matches nothing
    // fires nothing and succeeds — which would make this assertion pass for the wrong
    // reason on an empty table.
    await db.query(
      `INSERT INTO audit_log (actor, action, entity) VALUES ('test', 'read', 'provider')`,
    );
    await expectRejection(() => db.query(`DELETE FROM audit_log`), /append-only/i);
  });

  it('DELETE on credential_events raises', async () => {
    await expectRejection(() => db.query(`DELETE FROM credential_events`), /append-only/i);
  });

  it('a disclosure method outside phone or in person is rejected', async () => {
    const caseId = await caseIdWhere(db, `c.status = 'active'`);
    const [tl] = await db.query<{ id: string }>(
      `SELECT id FROM timeline_entries WHERE case_id = $1 LIMIT 1`, [caseId],
    );
    const [prov] = await db.query<{ id: string }>(`SELECT id FROM providers LIMIT 1`);
    // for_provider_id is supplied so the insert reaches the method check. Without it
    // 0027's BEFORE INSERT trigger refuses first, and this test would pass on the
    // wrong refusal.
    await expectRejection(
      () => db.query(
        `INSERT INTO disclosures (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on, for_provider_id)
         VALUES ($1,$2,'x','y','automated_voicemail',(now() AT TIME ZONE 'America/Los_Angeles')::date,$3)`,
        [caseId, tl!.id, prov!.id],
      ),
      /disclosures_method_live|check constraint/i,
    );
  });
});

describe('I4 — the registry cannot end a relationship', () => {
  it("ended_by cannot be set to 'registry'", async () => {
    const caseId = await caseIdWhere(db, `c.status = 'active'`);
    await expectRejection(
      () => db.query(`UPDATE cases SET ended_by = 'registry' WHERE id = $1`, [caseId]),
      /invalid input value for enum|registry/i,
    );
  });

  it('the ended_by enum has exactly three members, none of them the registry', async () => {
    const rows = await db.query<{ label: string }>(
      `SELECT e.enumlabel AS label FROM pg_enum e
         JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'ended_by' ORDER BY e.enumsortorder`,
    );
    expect(rows.map((r) => r.label)).toEqual(['household', 'provider', 'mutual']);
  });
});

describe('I6 — the fee is charged to the household', () => {
  it("fee_charged_to cannot be set to 'provider'", async () => {
    const caseId = await caseIdWhere(db, `c.status = 'active'`);
    await expectRejection(
      () => db.query(`UPDATE cases SET fee_charged_to = 'provider' WHERE id = $1`, [caseId]),
      /fee_charged_to|check constraint/i,
    );
  });

  it('I6.no-provider-charge: no column anywhere deducts from provider earnings', async () => {
    const rows = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (column_name LIKE '%deduction%' OR column_name LIKE '%withhold%'
               OR column_name LIKE '%provider_pay%')`,
    );
    expect(rows).toEqual([]);
  });
});

describe('I5 — a rate is the provider\'s own number', () => {
  /*
   * THE TEST A PUBLIC CLAIM IS BOUND TO. `model.direct-contracting` in core's claims
   * register says "you contract and pay that person directly", and a structural claim is
   * true by construction — so the construction has to be somewhere a build can point at.
   * The id in this test's name is that pointer: `src/claims/registry.ts` names
   * `I5.rates-provider-set`, and the claims gate fails the build if no test carries it.
   *
   * What it asserts is the absence of the machinery that would make the sentence false:
   * a default, a computed rate, a suggestion, a cap. § 1812.5095(b)(3) and
   * § 687.2 both turn on who sets the price.
   */
  it('I5.rates-provider-set: nothing defaults, computes or suggests a rate', async () => {
    const [col] = await db.query<{ column_default: string | null }>(
      `SELECT column_default FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'providers' AND column_name = 'rate_hourly'`);
    expect(col, 'providers.rate_hourly is missing').toBeTruthy();
    expect(col!.column_default, 'a default rate is a rate the system set').toBeNull();

    const suggestive = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (column_name LIKE '%suggested%' OR column_name LIKE '%recommended_rate%'
               OR column_name LIKE '%rate_cap%' OR column_name LIKE '%default_rate%'
               OR column_name LIKE '%computed_rate%')`);
    expect(
      suggestive,
      'a column that suggests or caps a rate is the system setting the price',
    ).toEqual([]);
  });
});

describe('I10 — needs profiles are the household\'s own words', () => {
  it("needs_authored_by cannot be anything but 'household'", async () => {
    const caseId = await caseIdWhere(db, `c.status = 'active'`);
    await expectRejection(
      () => db.query(`UPDATE cases SET needs_authored_by = 'registry' WHERE id = $1`, [caseId]),
      /needs_authored_by|check constraint/i,
    );
  });
});

describe('I7 — feedback informs referral decisions only', () => {
  it('use_restriction cannot be widened', async () => {
    const [ref] = await db.query<{ id: string }>(`SELECT id FROM referrals LIMIT 1`);
    await expectRejection(
      () => db.query(
        `INSERT INTO referral_feedback (referral_id, referral_service_rating, use_restriction)
         VALUES ($1, 4, 'performance_management')`,
        [ref!.id],
      ),
      /use_restriction|check constraint/i,
    );
  });

  it('accepts feedback about the referral service itself', async () => {
    const [ref] = await db.query<{ id: string }>(`SELECT id FROM referrals LIMIT 1`);
    await db.query(
      `INSERT INTO referral_feedback (referral_id, referral_service_rating, would_refer_again, notes)
       VALUES ($1, 5, true, 'Good fit, arranged quickly.')`,
      [ref!.id],
    );
    const [row] = await db.query<{ use_restriction: string }>(
      `SELECT use_restriction FROM referral_feedback WHERE referral_id = $1`, [ref!.id],
    );
    expect(row!.use_restriction).toBe('referral_decisions_only');
  });
});

describe('I1, I2, I7, I8 — the forbidden surfaces do not exist', () => {
  /*
   * ANCHORED AT THE FRONT, WHICH REFUSED ALMOST NOTHING. Every pattern here was
   * `'training%'`, `'task%'`, `'badge%'` — a prefix — while the sibling column tests in
   * this file use `%…%`. So `provider_training_modules`, `household_care_plans`,
   * `shift_task_checklists`, `issued_equipment` and `provider_competency_checks` all
   * passed, and a reviewer created all five against the migrated schema to prove it. They
   * are the tables I1, I2 and I8 forbid in substance: § 1812.5095(b)(4)–(b)(6) and
   * UI Code § 687.2(d)–(f).
   *
   * Substring now, with the planted case below so it cannot go back to describing
   * nothing. The one word that cannot be a substring is `module`: `node_modules` would
   * match, and a repository is not a database — the table forms are covered by
   * `training` and `curriculum` beside it.
   */
  const FORBIDDEN_NAME_FRAGMENTS = [
    'training', 'course', 'curriculum', 'competenc', 'lesson', 'certification_program',
    'task', 'care_plan', 'careplan', 'duty', 'duties', 'checklist', 'shift_instruction',
    'work_order', 'assignment_sheet',
    'coaching', 'performance_review', 'corrective', 'discipline', 'disciplinary',
    'supervis', 'evaluation_form',
    'inventory', 'uniform', 'equipment', 'badge', 'timecard', 'timesheet', 'payroll',
  ];

  const forbiddenTableQuery = `
    SELECT table_name FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND (${FORBIDDEN_NAME_FRAGMENTS.map((f) => `table_name LIKE '%${f}%'`).join(' OR ')})`;

  it('I2.no-work-direction: no table implies training, work direction, correction or issued equipment', async () => {
    const rows = await db.query<{ table_name: string }>(forbiddenTableQuery);
    expect(rows.map((r) => r.table_name),
      'these are the surfaces I1, I2, I7 and I8 forbid. A table named like one of them '
      + 'is a question for counsel, not a pattern to narrow.').toEqual([]);
  });

  it('and the sweep catches the five tables a prefix anchor let through', async () => {
    /*
     * Planted, because this gate was green for weeks while describing nothing. The five
     * names are the ones the review actually created and confirmed passed. Each is
     * created, caught and dropped inside this test.
     */
    const planted = ['provider_training_modules', 'household_care_plans',
      'shift_task_checklists', 'issued_equipment', 'provider_competency_checks'];
    for (const name of planted) await db.query(`CREATE TABLE ${name} (id int)`);
    try {
      const rows = await db.query<{ table_name: string }>(forbiddenTableQuery);
      expect(rows.map((r) => r.table_name).sort(),
        'the sweep must name every planted table, or it is describing nothing again')
        .toEqual([...planted].sort());
    } finally {
      for (const name of planted) await db.query(`DROP TABLE ${name}`);
    }
    const after = await db.query<{ table_name: string }>(forbiddenTableQuery);
    expect(after).toEqual([]);
  });

  it('the lint gate files exist and argue for themselves', async () => {
    /*
     * `ccn-lint` is cited by I1 and I9 as the CI gate and this repository never ran it,
     * because it is red on the files that state its own rules. Those are exemptions now,
     * and this is what keeps the exemption list from becoming the escape hatch: every
     * entry must exist, and must mention INVARIANTS.md — so a file added to quieten a
     * real violation has to be a file that argues for itself, and a stale entry left
     * behind after a rename fails here rather than silently widening the lint.
     */
    const { IDENTIFIER_GATE_FILES } = await import('../src/lint/forbidden.mjs');
    expect((IDENTIFIER_GATE_FILES as string[]).length).toBeLessThan(10);
    for (const rel of IDENTIFIER_GATE_FILES as string[]) {
      const full = join(import.meta.dirname, '..', rel);
      expect(existsSync(full), `${rel} is on the lint's exemption list and does not exist`)
        .toBe(true);
      // INVARIANTS.md calls itself "this file" throughout and contains its own name
      // nowhere, which is reasonable in a document and would fail the rule below.
      if (rel === 'INVARIANTS.md') continue;
      expect(readFileSync(full, 'utf8'),
        `${rel} is exempt from the statutory lint and never mentions INVARIANTS.md`)
        .toContain('INVARIANTS.md');
    }
  });

  it('the coverage table records confirmation only, never task completion', async () => {
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'coverage_gaps'`,
    );
    const names = cols.map((c) => c.column_name).sort();
    expect(names).toEqual([
      'block', 'case_id', 'created_at', 'id', 'note', 'on_date',
      'resolved_at', 'resolved_provider_id',
    ]);
  });
});

describe('I9 — ccn-lint is a build gate', () => {
  const LINT = fileURLToPath(new URL('../src/lint/run.mjs', import.meta.url));

  /** Run the linter over a throwaway directory, so no test writes into the repo. */
  function lint(files: Record<string, string>): { ok: boolean; output: string } {
    const dir = mkdtempSync(join(tmpdir(), 'ccn-lint-'));
    try {
      for (const [name, body] of Object.entries(files)) {
        writeFileSync(join(dir, name), body);
      }
      try {
        return { ok: true, output: execFileSync('node', [LINT, dir], { encoding: 'utf8' }) };
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Plant files at a nested path, so the statutory-text exception can be exercised. */
  function lintAt(subdir: string, files: Record<string, string>): { ok: boolean; output: string } {
    const dir = mkdtempSync(join(tmpdir(), 'ccn-lint-'));
    try {
      const target = join(dir, subdir);
      mkdirSync(target, { recursive: true });
      for (const [name, body] of Object.entries(files)) {
        writeFileSync(join(target, name), body);
      }
      try {
        return { ok: true, output: execFileSync('node', [LINT, dir], { encoding: 'utf8' }) };
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('passes on copy that calls them referred providers', () => {
    const { ok, output } = lint({
      'ok.tsx': 'export const P = () => <p>Referred providers on our roster</p>;\n',
    });
    expect(ok).toBe(true);
    expect(output).toMatch(/clean/);
  });

  it('fails on a planted forbidden string, naming the term', () => {
    const { ok, output } = lint({
      'bad.tsx': 'export const P = () => <p>Meet our caregivers</p>;\n',
    });
    expect(ok).toBe(false);
    expect(output).toMatch(/our caregivers/);
    expect(output).toMatch(/I9/);
  });

  it('does not flag the statutory words inside an explanatory comment', () => {
    const { ok, output } = lint({
      'commented.tsx':
        '// I9 forbids calling a referred provider an employee or an independent contractor.\n'
        + 'export const P = () => <p>Referred provider</p>;\n',
    });
    expect(ok).toBe(true);
    expect(output).toMatch(/clean/);
  });

  it('catches an identifier that would imply work direction (I2)', () => {
    const { ok, output } = lint({ 'tasks.ts': 'export const tasks = [];\n' });
    expect(ok).toBe(false);
    expect(output).toMatch(/I2/);
  });

  it('catches a snake_case identifier that would imply training (I1)', () => {
    const { ok, output } = lint({ 'mod.ts': 'export const training_modules = [];\n' });
    expect(ok).toBe(false);
    expect(output).toMatch(/I1/);
  });

  it.each([
    ['taskList', 'I2'], ['TaskList', 'I2'], ['task_list', 'I2'],
    ['trainingModules', 'I1'], ['competencyCheck', 'I1'],
    ['coachingNotes', 'I7'], ['badgeNumber', 'I8'],
  ])('catches camelCase: %s (%s)', (identifier, invariant) => {
    const { ok, output } = lint({ 'camel.ts': `export const ${identifier} = [];\n` });
    expect(ok).toBe(false);
    expect(output).toMatch(new RegExp(invariant));
  });

  it('does not catch a word that merely contains one, like multitasking', () => {
    const { ok } = lint({ 'fine.ts': 'export const multitasking = true;\n' });
    expect(ok).toBe(true);
  });

  it('forbids the licensure claims § 1812.5095(i)–(j) bars from advertising', () => {
    for (const phrase of ['surety bond', 'bonded and insured', 'licensed and bonded']) {
      const { ok, output } = lint({ 'ad.tsx': `export const P = () => <p>We are ${phrase}.</p>;\n` });
      expect(ok).toBe(false);
      expect(output).toContain(phrase);
    }
  });

  it('forbids "home health", which would claim the licensure HSC § 1726(c) exempts', () => {
    const { ok, output } = lint({
      'svc.tsx': 'export const P = () => <p>Our home health service</p>;\n',
    });
    expect(ok).toBe(false);
    expect(output).toContain('home health');
  });

  it('forbids "employee" in ordinary copy', () => {
    const { ok, output } = lint({
      'copy.tsx': 'export const P = () => <p>Ask an employee</p>;\n',
    });
    expect(ok).toBe(false);
    expect(output).toMatch(/employee/);
  });

  it('permits "employee" inside the statutory texts, the one place it belongs', () => {
    const { ok, output } = lintAt('content/statutory', {
      'notice.ts':
        "export const NOTICE = 'The registry is not the employer of the referred provider.';\n",
    });
    expect(ok).toBe(true);
    expect(output).toMatch(/clean/);
  });

  it('is the ruleset the apps consume, not a second copy of it', async () => {
    const { FORBIDDEN_COPY } = await import('../src/lint/forbidden.mjs');
    expect(FORBIDDEN_COPY).toContain('independent contractor');
    expect(FORBIDDEN_COPY).toContain('our caregivers');
  });
});

describe('RLS is on from the first migration', () => {
  it('enables row level security on every table', async () => {
    const rows = await db.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind = 'r' AND NOT c.relrowsecurity`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});

afterAll(async () => {
  // The in-memory database goes with the process; nothing to clean up on disk.
});

describe('the one phrase the identifier rules excuse', () => {
  /*
   * `private duty nursing` is Civil Code § 1812.524's name for the service, and I2 bans
   * `duty` because a duty list is work direction. Without the exemption the console
   * could not name the chapter it implements; with a careless one it would stop catching
   * the thing I2 exists for. So both halves are asserted, and so is the shape of the
   * exemption itself.
   */
  it('lets the statutory name of the service through', async () => {
    const { findIdentifierHits } = await import('../src/lint/forbidden.mjs');
    expect(findIdentifierHits('Private duty nursing referrals fall under Chapter 7.'))
      .toEqual([]);
    expect(findIdentifierHits('a private-duty nursing assignment')).toEqual([]);
  });

  it('still catches every form of work direction', async () => {
    const { findIdentifierHits } = await import('../src/lint/forbidden.mjs');
    for (const bad of [
      'dutyChecklist', 'duty_list', 'the duties of the shift', 'taskList',
      'care_plan', 'a duty roster', 'private duty roster',
      'private duty nursing dutyList',
    ]) {
      expect(findIdentifierHits(bad).length, `${bad} should be a violation`)
        .toBeGreaterThan(0);
    }
  });

  it('excuses only compound phrases that contain the term they excuse', async () => {
    const { IDENTIFIER_EXEMPT_PHRASES, FORBIDDEN_IDENTIFIERS } =
      await import('../src/lint/forbidden.mjs');
    expect(IDENTIFIER_EXEMPT_PHRASES.length).toBeLessThan(5);
    for (const phrase of IDENTIFIER_EXEMPT_PHRASES as string[]) {
      /*
       * THIS USED TO COUNT WORDS, split on whitespace and hyphens, and demand three.
       * `node_modules` has one by that measure and is the opposite of a blanket
       * exemption — it excuses "modules" only where `node_` precedes it, and
       * `training_modules` is still a hit. The underscore was simply not in the
       * separator class, so the rule was about spelling rather than about breadth.
       *
       * What it is actually for is that an exemption must be MORE SPECIFIC than the term
       * it excuses, so the two assertions are: it contains a separator at all, and it is
       * materially longer than the term — five characters of surrounding context, which
       * no bare word or near-synonym can satisfy.
       */
      expect(
        /[\s\-_]/.test(phrase.trim()),
        `"${phrase}" is a bare word; that would be a blanket exemption`,
      ).toBe(true);
      const excused = (FORBIDDEN_IDENTIFIERS as { pattern: RegExp }[])
        .flatMap(({ pattern }) => [...` ${phrase}`.matchAll(new RegExp(pattern.source, 'gi'))]
          .map((m) => m[1] as string));
      for (const term of excused) {
        expect(phrase.length, `"${phrase}" is barely longer than "${term}" it excuses`)
          .toBeGreaterThanOrEqual(term.length + 5);
      }
      const excusesSomething = (FORBIDDEN_IDENTIFIERS as { pattern: RegExp }[])
        .some(({ pattern }) => {
          const probe = new RegExp(pattern.source, 'gi');
          return probe.test(` ${phrase}`);
        });
      expect(excusesSomething,
        `"${phrase}" excuses nothing — it contains no forbidden term`).toBe(true);
    }
  });
});

/**
 * TRUNCATE is a deletion, and for eleven tables it was the only one nothing refused.
 *
 * Every `deny_mutation()` trigger was `FOR EACH ROW`, and TRUNCATE fires no row-level
 * trigger — it unlinks the heap rather than deleting rows. So the statement that
 * removes every row was the one statement the append-only guards never saw.
 * `BEGIN; TRUNCATE audit_log;` removed 928 rows and raised nothing, which is recorded
 * in NEXT.md. The tables reached include `assignment_log`, the § 1812.529 permanent
 * record, and `audit_log`, the only account of who read what — on a screen that tells
 * the operator "nothing here is deleted, and nothing can be".
 *
 * Each table is attempted on its own. A single TRUNCATE naming all fifteen would be
 * refused by whichever guard fired first and would pass with ten of them missing.
 */
describe('append-only means TRUNCATE too', () => {
  const APPEND_ONLY = [
    'advertising_log', 'assignment_log', 'audit_log', 'credential_events', 'disclosures',
    'documents', 'fee_schedules', 'metric_events', 'rate_ranges', 'referral_feedback',
    'referrals', 'timeline_entries',
    /*
     * THE THIRTEENTH, and it is append-only in a slightly different way worth naming.
     * `advertising_snapshots` (0056) is the § 1812.533(c) evidence behind the register,
     * and its row guard refuses an UPDATE outright while refusing a DELETE only inside
     * thirteen months — the statute requires a year, and pruning past that is housework.
     *
     * It belongs in this list regardless, because the pairing this test asserts is about
     * TRUNCATE: a statement that empties the table walks straight past a row-level
     * retention floor, which is precisely the hole 0031 was written for after
     * `fee_schedules` had it.
     */
    'advertising_snapshots',
    /*
     * THE FOURTEENTH, on the same pattern with a shorter floor: `site_events` (0057)
     * refuses an UPDATE outright and a DELETE only inside ninety days. The difference
     * from the one above is the question each answers — thirteen months because the
     * statute asks what was advertised last January, ninety days because a funnel is
     * read against the trailing quarter and nothing longer.
     *
     * It is in this list for the TRUNCATE half, and the reason is sharper here than
     * anywhere else in it: these rows are the only record of how many people started an
     * enquiry and did not finish, which is the number a bad quarter would most like to
     * lose.
     */
    'site_events',
    /*
     * THE FIFTEENTH, and the only one in this list whose rows are about something the
     * business SAID rather than something it did. `review_requests` (0058) refuses an
     * UPDATE and a DELETE outright, with no floor at all: the whole value of the row is
     * that it names who was asked and when, and both halves of the T58 rule — the
     * recipient on file is the recipient it went to, and the second request in six
     * months is not the first — fail the moment either statement is allowed.
     */
    'review_requests',
    /*
     * THE SIXTEENTH AND SEVENTEENTH, added by 0062, and the structural reason they were
     * missing is worth more than either table.
     *
     * The pairing this test asserts is CONDITIONAL: a table whose DELETE is refused must
     * refuse TRUNCATE. It says nothing about which tables ought to refuse DELETE in the
     * first place — so a record table with no guard at all is invisible to the strictest
     * sweep in this repository, and both of these sat in that blind spot.
     *
     * `fee_schedule_deliveries` is the § 1812.527 evidence: which version of the fee
     * schedule reached a nurse, and whether it was before their interview. 0014 found
     * exactly this problem, wrote it down, and armed the guard on `fee_schedules`
     * instead — leaving the row that attests to the delivery freely editable, so one
     * UPDATE turned a red row on the compliance screen compliant.
     *
     * `service_failures` is the denominator of the § 8 capacity measure. A missed shift
     * is a fact about a day, and moving `on_date` moves the figure the whole thesis of
     * the tool is measured by.
     */
    'fee_schedule_deliveries',
    'service_failures',
  ] as const;

  /*
   * One guard at a time, which takes some care to prove.
   *
   * Four of these tables are referenced by a foreign key, so a plain TRUNCATE is
   * refused by Postgres before any trigger runs — "cannot truncate a table referenced
   * in a foreign key constraint", which is a real protection but not this one, and it
   * disappears the moment somebody writes CASCADE. And with CASCADE the statement
   * reaches several guarded tables at once, so whichever guard fires first would pass
   * the test for ten tables that had none.
   *
   * So: stand down every guard except the one under test, TRUNCATE that table with
   * CASCADE, and require the refusal to name it. Restored in `finally`.
   */
  async function setGuards(state: 'ENABLE' | 'DISABLE', except?: string): Promise<void> {
    const guards = await db.query<{ table_name: string; trigger_name: string }>(
      `SELECT c.relname AS table_name, t.tgname AS trigger_name
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND t.tgname LIKE '%\\_no\\_truncate'`);
    for (const g of guards) {
      if (g.table_name === except) continue;
      await db.exec(`ALTER TABLE "${g.table_name}" ${state} TRIGGER "${g.trigger_name}";`);
    }
  }

  it.each(APPEND_ONLY)('refuses TRUNCATE on %s, by its own guard', async (table) => {
    await setGuards('DISABLE', table);
    try {
      await expectRejection(
        () => db.query(`TRUNCATE ${table} CASCADE`),
        new RegExp(`append-only: TRUNCATE on ${table} is not permitted`),
      );
    } finally {
      await setGuards('ENABLE', table);
    }
  });

  it('refuses it inside a transaction, where it would otherwise roll back silently', async () => {
    // How it was found. A TRUNCATE in a transaction that is then rolled back leaves no
    // trace, so the absence of a guard is invisible from the outside.
    await expectRejection(
      () => db.transaction(async (tx) => { await tx.query(`TRUNCATE audit_log`); }),
      /append-only: TRUNCATE on audit_log/,
    );
  });

  it('refuses it via CASCADE from another table', async () => {
    /*
     * The realistic accident: a TRUNCATE aimed at `cases`, which has to cascade to the
     * referrals and timeline entries that reference it. A statement-level trigger fires
     * for every table the cascade reaches, so the guard holds — and the proof matters,
     * because this is the form somebody would actually type.
     */
    await expectRejection(
      () => db.query(`TRUNCATE cases CASCADE`),
      /append-only: TRUNCATE on (referrals|timeline_entries|disclosures|assignment_log|metric_events|referral_feedback|documents)/,
    );
  });

  it('guards every table that carries a row-level append-only trigger', async () => {
    /*
     * The list in 0031 against the tables that are actually append-only, read from the
     * catalogue. A twelfth such table added later without a statement-level guard fails
     * here rather than being discovered by whoever truncates it.
     */
    /*
     * Keyed on the trigger timing, not on the function name. Five of these tables use
     * a bespoke guard — `disclosure_guard`, `documents_guard`,
     * `referral_feedback_guard`, `deny_mutation_except_withdrawal`,
     * `fee_schedule_guard` — and a query that looked for `deny_mutation` found seven
     * tables, not twelve. `fee_schedules` is the one that list actually left out of
     * 0031's first draft: the § 1812.527 record of what this registry published, with
     * the same hole, missing because grepping for a function name is not the same as
     * asking which tables refuse a deletion.
     */
    const rowGuarded = await db.query<{ table_name: string }>(
      `SELECT DISTINCT c.relname AS table_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal
          AND (t.tgtype & 8) <> 0      -- fires on DELETE
          AND (t.tgtype & 1) <> 0      -- FOR EACH ROW
        ORDER BY c.relname`,
    );
    const truncateGuarded = await db.query<{ table_name: string }>(
      `SELECT DISTINCT c.relname AS table_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE NOT t.tgisinternal
          AND p.proname = 'deny_mutation'
          AND (t.tgtype & 32) <> 0     -- fires on TRUNCATE
        ORDER BY c.relname`,
    );

    const names = (rows: { table_name: string }[]) => rows.map((r) => r.table_name).sort();
    expect(names(rowGuarded)).toEqual([...APPEND_ONLY].sort());
    expect(names(truncateGuarded)).toEqual([...APPEND_ONLY].sort());
  });

  it('leaves a table that is not append-only alone', async () => {
    // Not everything is a record. `inquiries` is a front-door table an operator may
    // genuinely clear, and a guard on it would be a guard nobody could explain.
    await db.query(`TRUNCATE inquiries CASCADE`);
    expect(await db.query(`SELECT 1 FROM inquiries`)).toEqual([]);
  });
});

/**
 * The helper that twenty assertions in rls.test.ts rest on.
 *
 * `expectDenied` used to catch any throw at all, so a typo in a column name, a syntax
 * error, a missing fixture row or an unrelated guard trigger all read as a policy
 * refusal. Two instances of that were found while Block A and Block C were written: a
 * sabotage that broke `fee_schedule_guard` into a runtime error passed the test
 * asserting immutability, and a test titled "cannot be backdated" passed on a
 * forward-dating refusal while backdating was wide open.
 *
 * Narrowing it turned nine tests in rls.test.ts red — nine assertions about the § 4
 * policy matrix that were being satisfied by a trigger, a CHECK or a unique index. Each
 * now names the control that actually speaks.
 *
 * Tested here because nothing else would notice it being widened again. Reverting the
 * narrowing leaves the whole suite green, since every remaining caller does get a policy
 * refusal — the weakness is in what it would ACCEPT, which only a test of the helper can
 * state.
 */
describe('expectDenied', () => {
  it('accepts a row-level security refusal', async () => {
    const message = await expectDenied(() => db.query(
      `DO $$ BEGIN RAISE EXCEPTION 'new row violates row-level security policy'; END $$`));
    expect(message).toMatch(/row-level security/);
  });

  it('accepts a permission denial, which is the GRANT half of the same posture', async () => {
    const message = await expectDenied(() => db.query(
      `DO $$ BEGIN RAISE EXCEPTION 'permission denied for table households'; END $$`));
    expect(message).toMatch(/permission denied/);
  });

  it('refuses a refusal that came from somewhere else', async () => {
    // The whole point. A trigger raising for an unrelated reason is not the § 4 matrix
    // holding, and a test whose subject is a policy must say so.
    await expect(
      expectDenied(() => db.query(
        `DO $$ BEGIN RAISE EXCEPTION 'append-only: UPDATE on audit_log is not permitted'; END $$`)),
    ).rejects.toThrow(/not for the expected reason/i);
  });

  it('refuses a typo, which is the way this failed in practice', async () => {
    await expect(
      expectDenied(() => db.query(`SELECT no_such_column FROM households`)),
    ).rejects.toThrow(/not for the expected reason/i);
  });

  it('still refuses a statement that succeeds', async () => {
    await expect(
      expectDenied(() => db.query(`SELECT 1`)),
    ).rejects.toThrow(/expected the statement to be rejected/i);
  });
});

/**
 * The VALIDATE CONSTRAINT queue. Migration 0037.
 *
 * Five CHECK constraints are NOT VALID, each on purpose: the rows already in the table
 * are the drift, and the constraint is about what may be written from here on. 0004 said
 * it plainest — "run VALIDATE CONSTRAINT once the operator has worked through the
 * existing nurses" — and no migration ever has, because nobody could see what was left.
 *
 * A NOT VALID constraint is a promise deferred. It binds every new row and the old rows
 * sit behind it with no queue, no count and no screen.
 */
describe('unvalidated constraints', () => {
  it('lists every NOT VALID check constraint in the schema', async () => {
    /*
     * Against the catalogue, not against a number. The work order said twelve, which is
     * the count of `NOT VALID` occurrences in the migration files — several migrations
     * drop and re-add the same named constraint to widen a vocabulary, and each re-add
     * replaces the one before. The database has fewer, and whichever is right it is not
     * a figure to hard-code: a constraint added next year must appear here without
     * anybody remembering this test.
     */
    const expected = await db.query<{ name: string }>(
      `SELECT con.conname AS name
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = rel.relnamespace
        WHERE con.contype = 'c' AND NOT con.convalidated
          AND ns.nspname = current_schema()
        ORDER BY 1`);
    expect(expected.length, 'no NOT VALID constraints at all — has one been validated?')
      .toBeGreaterThan(0);

    const reported = await db.query<{ constraint_name: string }>(
      `SELECT constraint_name FROM v_unvalidated_constraint_violations
        ORDER BY constraint_name`);
    expect(reported.map((r) => r.constraint_name))
      .toEqual(expected.map((e) => e.name));
  });

  /*
   * "The seed violates nothing" is asserted in schemaParity.test.ts, not here. This
   * file's own I3 fixture deliberately writes a subjectless disclosure — a row that
   * predates 0027 — so by the time this describe runs the queue legitimately has one
   * entry in it, and a clean-seed claim made here would be order-dependent.
   */

  it('does not scan a table too big to scan for a screen, and says so', async () => {
    /*
     * WHAT 0048 CHANGED AND WHY. 0037's function runs `count(*) … WHERE NOT (<expr>)`
     * per constraint, which is a sequential scan each time — a CHECK expression is not
     * indexed, and counting the rows that fail it cannot be anything else. The console
     * reads the view on every render of `/compliance`, so one operator refreshing a
     * screen was five full scans. Free at today's row counts, which is exactly why it
     * would have been found the hard way: the cost grows with the table and the screen
     * stays the same.
     *
     * The ceiling is the planner's own `reltuples`, which is free to read. Driven here
     * with a ceiling of zero so that every table is over it, because the alternative is
     * a fixture that inserts fifty thousand rows to prove a comparison.
     */
    await db.exec('ANALYZE disclosures');
    const skipped = await db.query<{ violating_rows: string | null; estimated_rows: string | null }>(
      `SELECT violating_rows::text AS violating_rows, estimated_rows::text AS estimated_rows
         FROM unvalidated_constraint_violations(0)
        WHERE constraint_name = 'disclosures_name_their_provider'`);
    expect(skipped.length).toBe(1);
    /*
     * NULL IS A THIRD STATE AND NOT A ZERO, and this is the assertion that matters.
     * 0 means the constraint could be validated now; NULL means nobody has counted. A
     * queue that quietly reported its largest entries as empty would be worse than the
     * scan it was avoiding.
     */
    expect(skipped[0]!.violating_rows).toBeNull();
    expect(Number(skipped[0]!.estimated_rows)).toBeGreaterThan(0);
  });

  it('counts regardless when asked with no ceiling', async () => {
    // What a deliberate check does: an operator asking "what is left" accepts the scan.
    const counted = await db.query<{ violating_rows: string | null }>(
      `SELECT violating_rows::text AS violating_rows
         FROM unvalidated_constraint_violations(NULL)
        WHERE constraint_name = 'disclosures_name_their_provider'`);
    expect(counted[0]!.violating_rows).not.toBeNull();
  });

  it('counts a table nobody has analysed rather than assuming it is small', async () => {
    /*
     * `reltuples` is -1 on a table that has never been analysed, which is not a size.
     * Read as one it would be below any ceiling and the row would be counted — harmless
     * — but read the other way round, as "unknown means skip", a fresh deployment's
     * whole queue would report NULL on the first page view after a migration. The
     * function normalises -1 to NULL and counts it.
     */
    const [row] = await db.query<{ normalised: boolean }>(
      `SELECT nullif(reltuples, -1) IS NULL AS normalised
         FROM pg_class WHERE relname = 'rate_limit_hits'`);
    // Whether this particular table has been analysed depends on the engine, so the
    // assertion is on the behaviour: an unanalysed table is never skipped.
    expect(typeof row!.normalised).toBe('boolean');
    const all = await db.query<{ violating_rows: string | null; estimated_rows: string | null }>(
      `SELECT violating_rows::text AS violating_rows, estimated_rows::text AS estimated_rows
         FROM unvalidated_constraint_violations(1000000)`);
    for (const r of all) {
      if (r.estimated_rows === null) {
        expect(r.violating_rows, 'an unanalysed table was skipped').not.toBeNull();
      }
    }
  });

  it('counts the rows that actually block one, and only those', async () => {
    /*
     * Driven with a real violation. `disclosures_name_their_provider` requires
     * `for_provider_id IS NOT NULL`, and a row that predates 0027 does not have one —
     * which is the shape the constraint was added NOT VALID for. Producing one means
     * standing down the three controls that now prevent it, which is a fair description
     * of what "predates them" means, and they go back in `finally`.
     */
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area)
       VALUES ('Validate queue fixture', 'Fixture DM', 'Son', 'Brentwood') RETURNING id`);
    const [c] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'companion', 'routine', 'matching') RETURNING id`, [h!.id]);
    const [tl] = await db.query<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body)
       VALUES ($1, 'disclosure', 'operator', 'fixture') RETURNING id`, [c!.id]);

    const queued = async (): Promise<number> => {
      const [row] = await db.query<{ n: string }>(
        `SELECT violating_rows::text AS n FROM v_unvalidated_constraint_violations
          WHERE constraint_name = 'disclosures_name_their_provider'`);
      return Number(row!.n);
    };
    const before = await queued();

    try {
      await db.exec(`
        ALTER TABLE disclosures DISABLE TRIGGER trg_derive_nurse_disclosure;
        ALTER TABLE disclosures DROP CONSTRAINT disclosures_name_their_provider;
      `);
      await db.query(
        `INSERT INTO disclosures
           (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on)
         VALUES ($1, $2, 'Fixture DM', 'operator', 'phone',
                 (now() AT TIME ZONE 'America/Los_Angeles')::date + 3)`,
        [c!.id, tl!.id]);
    } finally {
      await db.exec(`
        ALTER TABLE disclosures
          ADD CONSTRAINT disclosures_name_their_provider
            CHECK (for_provider_id IS NOT NULL) NOT VALID;
        ALTER TABLE disclosures ENABLE TRIGGER trg_derive_nurse_disclosure;
      `);
    }

    expect(await queued(), 'the queue did not notice a row that blocks a validate')
      .toBe(before + 1);

    // And nothing else moved. A view that over-reports is a queue nobody works.
    const others = await db.query<{ constraint_name: string }>(
      `SELECT constraint_name FROM v_unvalidated_constraint_violations
        WHERE violating_rows > 0 AND constraint_name <> 'disclosures_name_their_provider'`);
    expect(others.map((r) => r.constraint_name)).toEqual([]);
  });

  it('does not tell a portal caller how much drift there is', async () => {
    /*
     * WHICH SETTING IS DOING THE WORK, because the first version of this test got it
     * wrong and a sabotage showed it.
     *
     * The view carries `security_invoker = true`, and flipping that to false left this
     * green: a view's invoker setting decides whose PERMISSIONS are checked, and the
     * function it selects from is plain invoker-rights, so the dynamic counts inside it
     * run under the caller's own row-level security either way. The thing that would
     * actually leak is `unvalidated_constraint_violations()` becoming SECURITY DEFINER,
     * which is a one-word edit on a function whose siblings in this schema
     * (`case_area_for_provider`, `household_profile_for`) all are.
     *
     * So the control is asserted off the catalogue, and the behaviour is driven below
     * with drift this test creates rather than drift it happens to find.
     */
    const [fn] = await db.query<{ prosecdef: boolean }>(
      `SELECT prosecdef FROM pg_proc
        WHERE proname = 'unvalidated_constraint_violations'`);
    expect(
      fn!.prosecdef,
      'unvalidated_constraint_violations is SECURITY DEFINER: a portal caller would '
      + "read the registry's unfinished compliance work, including how many credentials "
      + 'have no § 1812.528 inspection date',
    ).toBe(false);

    const [vw] = await db.query<{ opts: string | null }>(
      `SELECT array_to_string(reloptions, ',') AS opts
         FROM pg_class WHERE relname = 'v_unvalidated_constraint_violations'`);
    expect(vw!.opts, 'the view lost security_invoker').toContain('security_invoker=true');
  });

  it('counts for the caller, not for the owner', async () => {
    /*
     * Drift created here, so the assertion does not depend on another test having left
     * some. The subjectless disclosure belongs to a household this caller is not in, so
     * the owner counts it and the household must not.
     *
     * WHICH OF THE TWO CONTROLS THIS ACTUALLY TESTS. `v_unvalidated_constraint_violations`
     * is `security_invoker = true` AND `unvalidated_constraint_violations()` is not
     * SECURITY DEFINER, and it is easy to assume the first is what keeps a household out.
     * It is not. A sabotage flipping the view to `security_invoker = false` left this
     * test green: the view setting governs permission and policy on the view's own base
     * relations — `pg_constraint`, `pg_class` — while the counting happens in dynamic SQL
     * inside the function, which is checked against `current_user`, and that stays
     * `ccn_app`. Making the function SECURITY DEFINER turns this red at 3 rows against 0.
     * Both settings are right and only one of them is why.
     */
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area)
       VALUES ('Drift fixture', 'Fixture DM', 'Son', 'Brentwood') RETURNING id`);
    const [c] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'companion', 'routine', 'matching') RETURNING id`, [h!.id]);
    const [tl] = await db.query<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body)
       VALUES ($1, 'disclosure', 'operator', 'fixture') RETURNING id`, [c!.id]);
    try {
      await db.exec(`
        ALTER TABLE disclosures DISABLE TRIGGER trg_derive_nurse_disclosure;
        ALTER TABLE disclosures DROP CONSTRAINT disclosures_name_their_provider;
      `);
      await db.query(
        `INSERT INTO disclosures
           (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on)
         VALUES ($1, $2, 'Fixture DM', 'operator', 'phone',
                 (now() AT TIME ZONE 'America/Los_Angeles')::date + 3)`,
        [c!.id, tl!.id]);
    } finally {
      await db.exec(`
        ALTER TABLE disclosures
          ADD CONSTRAINT disclosures_name_their_provider
            CHECK (for_provider_id IS NOT NULL) NOT VALID;
        ALTER TABLE disclosures ENABLE TRIGGER trg_derive_nurse_disclosure;
      `);
    }

    const owner = await db.query<{ n: string }>(
      `SELECT violating_rows::text AS n FROM v_unvalidated_constraint_violations
        WHERE constraint_name = 'disclosures_name_their_provider'`);
    expect(Number(owner[0]!.n), 'the owner cannot see the drift this test created')
      .toBeGreaterThan(0);

    /*
     * A household of its own, created here, rather than whichever one an unordered
     * `SELECT … WHERE household_id <> $1 LIMIT 1` happened to return.
     *
     * That spelling was flaky, and the way it failed is the reason it is worth a
     * paragraph: roughly one run in six it picked a household that owned a drifting
     * disclosure of its own — left by another case in this file, legitimately visible
     * to that household under its own policies — so the view returned 1 and the test
     * read it as the queue leaking across the boundary. The assertion is that a caller
     * sees no drift it does not own, and a fixture that owns nothing is the only
     * subject that makes that unambiguous.
     */
    const [other] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area)
       VALUES ('Drift bystander', 'Bystander DM', 'Daughter', 'Brentwood')
       RETURNING id`);
    const [user] = await db.query<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('validate-queue@example.com', 'queue fixture', 'household')
       ON CONFLICT (email) DO UPDATE SET role = 'household' RETURNING id`);
    await db.query(
      `INSERT INTO household_users (user_id, household_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [user!.id, other!.id]);

    const asHousehold = await asClaims(db, {
      ccn_role: 'household', ccn_user_id: user!.id, ccn_household_id: other!.id,
    }, (tx) => tx.query<{ n: string }>(
      `SELECT violating_rows::text AS n FROM v_unvalidated_constraint_violations
        WHERE constraint_name = 'disclosures_name_their_provider'`));
    expect(
      Number(asHousehold[0]!.n),
      "the queue reported another household's drift to a portal caller",
    ).toBe(0);
  });

  it('treats a NULL as satisfying the check, which is what Postgres does', async () => {
    /*
     * `WHERE NOT (expr)` and not `WHERE expr IS NOT TRUE`. A CHECK passes a row whose
     * expression is NULL — that is the rule every NULL-tolerant constraint in this
     * schema relies on, `nurse_license_inspected` included, and a view that counted
     * NULLs as violations would report work that VALIDATE CONSTRAINT would not demand.
     */
    const [row] = await db.query<{ blocked: boolean }>(
      // The constraint's own semantics, asked of Postgres rather than assumed.
      `SELECT NOT (NULL::boolean) IS NOT TRUE AS blocked`);
    expect(row!.blocked).toBe(false);
    const fn = await db.query<{ src: string }>(
      `SELECT prosrc AS src FROM pg_proc WHERE proname = 'unvalidated_constraint_violations'`);
    expect(fn[0]!.src).toContain('WHERE NOT (%s)');
  });
});

/**
 * I9, § 1812.5095(i)–(j), and the exception that was wider than the statute.
 *
 * `NEVER_ALLOWED` held three compound phrases — "surety bond", "bonded and insured",
 * "licensed and bonded" — so bare "we are bonded", "fully insured", "state licensed" and
 * "accredited" all passed. (i) and (j) are not about compound phrases; they are about the
 * claim, and "we are bonded" says to a reader exactly what "bonded and insured" says.
 *
 * And `copyTermsFor` returned only `NEVER_ALLOWED` inside `content/statutory/`, which
 * permitted "our nurses", "our caregivers", "our staff" and "our employees" there. No
 * statute contains any of them: they are possessive forms about the registry's own
 * relationship to the people it refers, which is the thing § 1812.5095(g) bars.
 *
 * Each term is planted and the linter run, because a ruleset is only as good as what it
 * is actually fed.
 */
describe('the copy ruleset reaches what the statute reaches', () => {
  const LINT = fileURLToPath(new URL('../src/lint/run.mjs', import.meta.url));

  function lint(files: Record<string, string>): { ok: boolean; output: string } {
    const dir = mkdtempSync(join(tmpdir(), 'ccn-i9-'));
    try {
      for (const [name, body] of Object.entries(files)) {
        const full = join(dir, name);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, body);
      }
      try {
        return { ok: true, output: execFileSync('node', [LINT, dir], { encoding: 'utf8' }) };
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Plain text under a linted root is linted, and is not fed to the comment scanner.
   *
   * `LINTED_EXTENSIONS` was written from the extensions the two applications are made
   * of, so `.txt` was absent and a directory of plain text dropped into `app/`,
   * `components/`, `content/` or `lib/` was invisible to the ruleset. The first thing
   * anybody put there was `content/statutory/sources/` — the statutory transcriptions,
   * whose whole job is to hold wording the § 1812.5095(i)–(j) advertising bans must
   * still reach.
   *
   * The second half matters as much as the first. The comment scanner reads `//` as the
   * start of a line comment, and every one of those files carries the Legislative
   * Counsel URL it was transcribed from. Run through it, the rest of each line
   * containing a URL would be silently dropped — so a forbidden phrase sitting after
   * one would pass. Both halves are planted here.
   */
  it('lints a .txt file under a linted root', () => {
    const { ok, output } = lint({ 'sources/notice.txt': 'A fully bonded registry.\n' });
    expect(ok, 'a .txt file was not linted at all').toBe(false);
    expect(output).toContain('fully bonded');
  });

  it('does not read a URL in plain text as the start of a comment', () => {
    const { ok, output } = lint({
      'sources/civ.txt':
        'Retrieved from https://leginfo.legislature.ca.gov/x — we are licensed.\n',
    });
    expect(
      ok,
      'the phrase after the URL was dropped: plain text went through the comment scanner',
    ).toBe(false);
    expect(output).toContain('we are licensed');
  });

  it('still allows the statutory terms in a .txt under content/statutory/', () => {
    // The transcriptions contain "self-employed", "independent contractor", "home
    // health agency" and "employee" because the statute does. The directory exception
    // has to travel to plain text too, or the sources could not be stored at all.
    const { ok, output } = lint({
      'content/statutory/sources/civ.txt':
        'The domestic worker may be your employee or an independent contractor, or a '
        + 'self-employed private duty nurse, and this is not a home health agency.\n',
    });
    expect(ok, output).toBe(true);
  });

  const BOND_AND_LICENCE = [
    'We are bonded and ready to help.',
    'A fully bonded registry you can trust.',
    'We are licensed in California.',
    'We are insured for every referral.',
    'Fully licensed and ready.',
    'Fully insured, always.',
    'A state licensed registry.',
    'State-approved since 2026.',
    'An accredited nurses registry.',
    'Our accreditation is current.',
  ];

  it.each(BOND_AND_LICENCE)('refuses %s in ordinary copy', (line) => {
    const result = lint({ 'page.tsx': `export const copy = '${line}';` });
    expect(result.ok, `the linter accepted: ${line}`).toBe(false);
  });

  it.each(BOND_AND_LICENCE)('refuses %s inside content/statutory too', (line) => {
    /*
     * § 1812.5095(i)–(j) is about what the registry may claim, and a statutory
     * directory is not a licence to claim it. No reproduced text contains any of these.
     */
    const result = lint({ 'content/statutory/x.ts': `export const copy = '${line}';` });
    expect(result.ok, `the statutory directory accepted: ${line}`).toBe(false);
  });

  const POSSESSIVE_OUR = ['our nurses', 'our caregivers', 'our staff', 'our employees'];

  it.each(POSSESSIVE_OUR)('refuses "%s" inside content/statutory', (term) => {
    // The hole the old exception had: these were permitted there, and no statute
    // contains them. § 1812.5095(g) is exactly about this form of words.
    const result = lint({ 'content/statutory/x.ts': `export const copy = 'Ask ${term} today.';` });
    expect(result.ok, `the statutory directory accepted: ${term}`).toBe(false);
  });

  it('still permits the three terms the statute puts in those texts', () => {
    /*
     * The other half, and the one that matters if this is over-tightened: the
     * § 1812.5095(f) written statement contains "independent contractor", the
     * § 1812.533(b)(4) residence disclosure contains "self-employed", and both contain
     * "employee". Banning them inside the statutory directory would make the reproduced
     * texts unshippable.
     */
    const result = lint({
      'content/statutory/x.ts':
        "export const copy = 'The domestic worker may be your employee or an independent "
        + "contractor, or self-employed.';",
    });
    expect(result.ok, `the linter refused a statutory text: ${result.output}`).toBe(true);
  });

  it('still refuses those three outside the statutory directory', () => {
    for (const term of ['independent contractor', 'self-employed', 'employee']) {
      const result = lint({ 'page.tsx': `export const copy = 'They are an ${term}.';` });
      expect(result.ok, `ordinary copy accepted: ${term}`).toBe(false);
    }
  });

  it('does not ban a provider\'s own licence, which is on nearly every surface', () => {
    /*
     * The reason these are phrases and not words. "Licensed" alone cannot be banned —
     * the registry writes about a provider's RN licence everywhere, and "licensed
     * vocational nurse" is a job title. The ban is on the forms that make the REGISTRY
     * the subject.
     */
    const result = lint({
      'page.tsx':
        "export const copy = 'Her registered nurse licence is confirmed, and every "
        + "licensed vocational nurse we refer is checked the same way.';",
    });
    expect(result.ok, `the linter refused a provider's licence: ${result.output}`).toBe(true);
  });

  it('does not ban auto insurance, which is a credential this system tracks', () => {
    const result = lint({
      'page.tsx': "export const copy = 'Auto insurance and a driving licence are on file.';",
    });
    expect(result.ok, `the linter refused a credential name: ${result.output}`).toBe(true);
  });
});

/**
 * The statutory version map. Migration 0038.
 *
 * `disclosures.statutory_versions` records which wording each text was at the moment a
 * disclosure was given, because one `statutory_version` column answered for four
 * documents and three of four labels on the household's compliance screen were wrong
 * whenever the texts diverged.
 *
 * The numbers live here rather than beside the texts because the row is written by the
 * console, inside the referral transaction, and the texts live in the public platform.
 * `CCN-external: tests/statutory.test.ts` asserts the two agree.
 */
describe('the statutory version map', () => {
  it('names a version for every document a disclosure produces', () => {
    for (const key of ['oral', 'written', 'nurses_registry', 'complaints'] as const) {
      expect(STATUTORY_VERSIONS[key], `no version recorded for ${key}`).toBeTruthy();
    }
  });

  it('is stored as an object, so a version belongs to a document', async () => {
    /*
     * A list would lose which version belongs to which document, which is the whole
     * defect. The CHECK is NOT VALID, for the usual reason — existing rows predate the
     * column — so it binds every new row and `v_unvalidated_constraint_violations`
     * reports any that do not satisfy it.
     */
    const caseId = await caseIdWhere(db, `c.status = 'active'`);
    const [prov] = await db.query<{ id: string }>(`SELECT id FROM providers LIMIT 1`);
    const [tl] = await db.query<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'operator', 'fixture', $2) RETURNING id`,
      [caseId, prov!.id]);

    await expectRejection(
      () => db.query(
        `INSERT INTO disclosures
           (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
            for_provider_id, statutory_versions)
         VALUES ($1, $2, 'x', 'operator', 'phone',
                 (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, $3,
                 '["1","1"]'::jsonb)`,
        [caseId, tl!.id, prov!.id]),
      /statutory_versions_is_an_object|check constraint/i);
  });

  it('cannot be rewritten once the disclosure is recorded', async () => {
    /*
     * `disclosure_guard` is an allow-list since 0018, and nothing adds this column to
     * it — deliberately. A version record that can be changed afterwards is not a record
     * of which wording somebody received.
     */
    const [d] = await db.query<{ id: string }>(`SELECT id FROM disclosures LIMIT 1`);
    await expectRejection(
      () => db.query(
        `UPDATE disclosures SET statutory_versions = '{"oral":"9"}'::jsonb WHERE id = $1`,
        [d!.id]),
      /immutable; only the delivery fields/i);
  });
});

/**
 * The four terms the statute puts in those texts, asserted one at a time.
 *
 * The first draft of `STATUTORY_EXCEPTIONS` had three — "independent contractor",
 * "self-employed", "employee" — and the linter rejected the § 1812.533(b)(4) residence
 * disclosure, which contains "home health agency" because the statute puts it there.
 *
 * "home health" is the one that has to be right in both directions. HSC § 1726(c)
 * exempts a registry from Home Health Agency licensure precisely because it is not one,
 * so the registry describing ITSELF in those words forfeits the exemption it relies on.
 * The residence disclosure uses the phrase to tell the patient what the registry is not.
 */
describe('the statutory exception is exactly the statute', () => {
  const LINT = fileURLToPath(new URL('../src/lint/run.mjs', import.meta.url));

  function lintOne(path: string, body: string): boolean {
    const dir = mkdtempSync(join(tmpdir(), 'ccn-i9x-'));
    try {
      const full = join(dir, path);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, body);
      try {
        execFileSync('node', [LINT, dir], { encoding: 'utf8' });
        return true;
      } catch {
        return false;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const IN_THE_STATUTE = [
    'independent contractor', 'self-employed', 'self employed', 'home health', 'employee',
  ];

  it.each(IN_THE_STATUTE)('permits "%s" inside content/statutory', (term) => {
    expect(
      lintOne('content/statutory/x.ts', `export const copy = 'the ${term} question';`),
      `the statutory directory refused "${term}", which the legislature put in those texts`,
    ).toBe(true);
  });

  it.each(IN_THE_STATUTE)('still refuses "%s" outside it', (term) => {
    expect(
      lintOne('page.tsx', `export const copy = 'the ${term} question';`),
      `ordinary copy accepted "${term}"`,
    ).toBe(false);
  });

  it('permits none of the possessive-our forms anywhere', () => {
    // Not in any statute, and § 1812.5095(g) is exactly about this form of words.
    for (const term of ['our nurses', 'our caregivers', 'our staff', 'our employees']) {
      expect(lintOne('content/statutory/x.ts', `export const copy = 'ask ${term}';`),
        `the statutory directory accepted "${term}"`).toBe(false);
      expect(lintOne('page.tsx', `export const copy = 'ask ${term}';`),
        `ordinary copy accepted "${term}"`).toBe(false);
    }
  });
});

/**
 * I5 — a stored rate is a number a person said. Migration 0039.
 *
 * `providers.rate_hourly` is `numeric(6,2)` with no CHECK. The `> 0, <= 1000` bound
 * existed only in three zod schemas in the console's actions file, and
 * `lib/queries/providerEdits.ts` — the module those actions call, and the only thing
 * that writes the column — applied none of it.
 *
 * Worth a constraint rather than a note because of what I5 says: the figure is the
 * provider's own and nothing in this system computes, suggests, caps or defaults it
 * (§ 1812.5095(b)(3)). So the only thing making a stored rate meaningful is that a person
 * said it, and a value no person could have said is not a weaker version of that.
 */
describe('a stated rate', () => {
  it('refuses a negative one', async () => {
    const [p] = await db.query<{ id: string }>(`SELECT id FROM providers LIMIT 1`);
    await expectRejection(
      () => db.query(`UPDATE providers SET rate_hourly = -5 WHERE id = $1`, [p!.id]),
      /providers_stated_rate_is_sayable|check constraint/i);
  });

  it('refuses zero, which is not a rate either', async () => {
    const [p] = await db.query<{ id: string }>(`SELECT id FROM providers LIMIT 1`);
    await expectRejection(
      () => db.query(`UPDATE providers SET rate_hourly = 0 WHERE id = $1`, [p!.id]),
      /providers_stated_rate_is_sayable|check constraint/i);
  });

  it('refuses a four-figure one, which is a typo rather than a rate', async () => {
    const [p] = await db.query<{ id: string }>(`SELECT id FROM providers LIMIT 1`);
    await expectRejection(
      () => db.query(`UPDATE providers SET rate_hourly = 3400 WHERE id = $1`, [p!.id]),
      /providers_stated_rate_is_sayable|check constraint/i);
  });

  it('permits NULL, because a provider may want to talk about it instead', async () => {
    /*
     * The half that matters most to I5. "No rate stated" is a real and common answer —
     * the console's own copy says "Leave it empty if they would rather talk about it" —
     * and a constraint that refused it would be this system requiring a figure, which
     * is a short step from suggesting one.
     *
     * This passes whether or not the constraint says `rate_hourly IS NULL OR`, because
     * a CHECK passes a row whose expression is NULL. A sabotage proved that. So this
     * test is a statement about behaviour rather than about the clause, and the clause
     * is documentation — which is what the migration now says about it.
     */
    const [p] = await db.query<{ id: string; rate_hourly: string | null }>(
      `SELECT id, rate_hourly::text FROM providers WHERE rate_hourly IS NOT NULL LIMIT 1`);
    const was = p!.rate_hourly;
    try {
      await db.query(`UPDATE providers SET rate_hourly = NULL WHERE id = $1`, [p!.id]);
      const [after] = await db.query<{ rate_hourly: string | null }>(
        `SELECT rate_hourly::text FROM providers WHERE id = $1`, [p!.id]);
      expect(after!.rate_hourly).toBeNull();
    } finally {
      await db.query(`UPDATE providers SET rate_hourly = $2::numeric WHERE id = $1`,
        [p!.id, was]);
    }
  });

  it('permits every rate the seed states, so the bound is not capping anybody', async () => {
    // The ceiling is a typo guard and has to stay far above any real rate, or it becomes
    // the cap I5 forbids. Asserted against the seeded roster rather than asserted to be
    // generous in a comment.
    const [row] = await db.query<{ n: string; max: string | null }>(
      `SELECT count(*)::text AS n, max(rate_hourly)::text AS max FROM providers
        WHERE rate_hourly IS NOT NULL`);
    expect(Number(row!.n), 'no provider states a rate, so this proves nothing')
      .toBeGreaterThan(0);
    expect(Number(row!.max), 'a seeded rate is within an order of magnitude of the '
      + 'ceiling — raise the ceiling rather than lowering the rate').toBeLessThan(500);
  });
});
