import { getDb, type DbHandle, type Tx } from '../db/client';
import { applyMigrations } from '../db/migrate';
import { seed } from '../db/seed';

let prepared: Promise<DbHandle> | null = null;

/** The shared in-memory database, migrated and seeded once per test process. */
export function seededDb(): Promise<DbHandle> {
  prepared ??= (async () => {
    const handle = await getDb();
    await applyMigrations(handle, { quiet: true });
    await handle.exec(`SET app.operator_id = 'test';`);
    await truncateAll(handle);
    await seed(handle);
    return handle;
  })();
  return prepared;
}

export const TEST_CTX = { actor: 'test@example.com', ip: null, userAgent: null };

/** Assert that a database statement is rejected, and that the message says why. */
export async function expectRejection(
  run: () => Promise<unknown>,
  matcher: RegExp,
): Promise<string> {
  try {
    await run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!matcher.test(message)) {
      throw new Error(`rejected, but not for the expected reason: ${message}`);
    }
    return message;
  }
  throw new Error('expected the statement to be rejected, but it succeeded');
}

export async function caseIdWhere(
  handle: DbHandle,
  where: string,
  params: unknown[] = [],
): Promise<string> {
  const [row] = await handle.query<{ id: string }>(
    `SELECT c.id FROM cases c JOIN households h ON h.id = c.household_id
      WHERE ${where} LIMIT 1`,
    params,
  );
  if (!row) throw new Error(`no case matching ${where}`);
  return row.id;
}

export async function providerIdByName(handle: DbHandle, name: string): Promise<string> {
  const [row] = await handle.query<{ id: string }>(
    `SELECT id FROM providers WHERE full_name = $1`, [name],
  );
  if (!row) throw new Error(`no provider named ${name}`);
  return row.id;
}

/**
 * Empty every table, enumerated from the database rather than from a list.
 *
 * A hand-maintained list silently stops covering tables that later migrations add — it
 * had already fallen behind `users` and all ten front-door tables, which is invisible on
 * an in-memory database that starts empty anyway, and shows up as a duplicate-key error
 * the second time the suite runs against a real Postgres.
 */
export async function truncateAll(handle: DbHandle): Promise<void> {
  const rows = await handle.query<{ table_name: string }>(
    // ORDER BY is load-bearing, not tidiness. TRUNCATE takes an ACCESS EXCLUSIVE lock
    // on every table named, in the order named. information_schema returns rows in no
    // guaranteed order, so two truncates could take the same locks in different orders
    // and deadlock — which is exactly what happened against a real Postgres: one run
    // green, the next failing in beforeAll with "deadlock detected" and skipping a
    // whole file. Every caller now takes the locks in the same order, so they queue
    // instead of deadlocking.
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema()
        AND table_type = 'BASE TABLE'
        AND table_name <> '_migrations'
      ORDER BY table_name`,
  );
  if (rows.length === 0) return;
  const names = rows.map((r) => `"${r.table_name}"`).join(', ');

  /*
   * Migration 0031 put a BEFORE TRUNCATE guard on the eleven append-only tables, which
   * is the whole point of it: TRUNCATE fires no row-level trigger, so it was the one
   * statement that could empty the § 1812.529 register and the audit log in silence.
   * Resetting a test database is the one legitimate caller, and it has to stand the
   * guards down to do it.
   *
   * Read from the catalogue, not from a list in this file. A twelfth append-only table
   * gets its guard from the same loop in 0031 and is handled here without anyone
   * remembering to come back.
   *
   * Re-enabled in `finally`. A guard left standing down does not make these tests pass
   * quietly — the TRUNCATE assertions in invariants.test.ts expect a refusal and would
   * fail loudly — but a test run is not a reason to leave a statutory record unguarded
   * on a database somebody pointed TEST_DATABASE_URL at.
   */
  const guards = await handle.query<{ table_name: string; trigger_name: string }>(
    `SELECT c.relname AS table_name, t.tgname AS trigger_name
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgname LIKE '%\\_no\\_truncate'
      ORDER BY c.relname`,
  );
  const setGuards = async (state: 'ENABLE' | 'DISABLE'): Promise<void> => {
    for (const g of guards) {
      await handle.exec(
        `ALTER TABLE "${g.table_name}" ${state} TRIGGER "${g.trigger_name}";`);
    }
  };

  await setGuards('DISABLE');
  try {
    // Ordering removes the cause; the retry covers anything else holding a lock when a
    // suite starts, which would otherwise fail the whole file rather than one test.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await handle.exec(`TRUNCATE ${names} RESTART IDENTITY CASCADE;`);
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (attempt >= 3 || !/deadlock|lock timeout|could not obtain lock/i.test(message)) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
      }
    }
  } finally {
    await setGuards('ENABLE');
  }
}

/**
 * Run statements as one of the four audiences.
 *
 * `SET LOCAL` inside a transaction, so the claim cannot leak into the next test through
 * a pooled connection — which would quietly turn a household into an operator and make
 * every policy assertion pass.
 */
export async function asClaims<T>(
  handle: DbHandle,
  claims: Record<string, string> | null,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return handle.transaction(async (tx) => {
    // Switch off the owning/superuser role first. Postgres exempts a superuser from
    // row-level security outright and a table owner unless the table is FORCEd, so
    // asserting the policy matrix as the connection's default role would pass every
    // test while enforcing nothing.
    await tx.query(`SET LOCAL ROLE ccn_app`);
    await tx.query(
      `SELECT set_config('request.jwt.claims', $1, true)`,
      [claims ? JSON.stringify(claims) : ''],
    );
    return fn(tx);
  });
}

/**
 * Assert a statement is refused BY ROW-LEVEL SECURITY, and nothing else.
 *
 * It used to catch any throw at all. So a typo in a column name, a syntax error, a
 * missing fixture row, or a guard trigger raising for an unrelated reason all read as a
 * policy refusal — and thirty-six call sites asserted the § 4 matrix through it. Two
 * instances of that were found while Block A and C were being written: a sabotage that
 * broke `fee_schedule_guard` into a runtime error passed the test asserting
 * immutability, and a test titled "cannot be backdated" passed on a forward-dating
 * refusal while backdating was wide open.
 *
 * Narrowed rather than replaced at each site, because the point is a rule: a test whose
 * subject is a POLICY must fail if the refusal came from anywhere else. A statement
 * refused by a trigger is a different assertion and `expectRejection` with the
 * trigger's own message is the way to make it — several call sites moved to that when
 * this was narrowed, which is the audit rather than a side effect of it.
 */
export async function expectDenied(run: () => Promise<unknown>): Promise<string> {
  return expectRejection(
    run,
    /row-level security|permission denied|violates row-level/i,
  );
}

/**
 * Insert a referral the way `makeReferral` does: with its § 1812.529 log sheet, in one
 * transaction.
 *
 * Fixtures used to insert into `referrals` directly, which stopped working the moment
 * the statute was enforced — correctly, because that is what the enforcement is for. The
 * helper exists so a test does not have to restate the pairing, and so a fixture cannot
 * drift into a shape production can no longer produce.
 *
 * THE DISCLOSURE IS WRITTEN HERE, not passed in. It used to be a parameter, and two
 * callers handed the same seeded disclosure to referrals on different cases — a fixture
 * that could only ever have worked because the database was not checking, which is
 * exactly what 0028 added. A helper that takes a disclosure id invites that mistake
 * again, so it no longer takes one: the disclosure is made for this case and this
 * provider, the way makeReferral makes it.
 */
export async function insertReferral(
  handle: DbHandle,
  input: {
    caseId: string;
    providerId: string;
    referredBy?: string;
    outcome?: string | null;
    /** Recorded as delivered, so an armed nursing disclosure does not block `active`. */
    nurseDisclosureDelivered?: boolean;
  },
): Promise<string> {
  const { chapter7Applies } = await import('../domain/care');
  const { ASSIGNMENT_LOG_INSERT, feeBasisOf } = await import('../domain/assignment');
  return handle.transaction(async (tx) => {
    const [kase] = await tx.query<{ care: string; fee_pct: string | null }>(
      `SELECT care, fee_pct FROM cases WHERE id = $1`, [input.caseId]);
    if (!kase) throw new Error(`insertReferral: no case ${input.caseId}`);
    // The provider's type, not just the care type. 0029 keys § 1812.529 on
    // chapter_7_applies, so an RN on a companion case needs the sheet and this helper
    // has to produce the same referral the application would.
    const [prov] = await tx.query<{ type: string }>(
      `SELECT type::text AS type FROM providers WHERE id = $1`, [input.providerId]);

    const [tl] = await tx.query<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'test', 'Spoken disclosure given (test fixture).', $2)
       RETURNING id`,
      [input.caseId, input.providerId],
    );
    const [disc] = await tx.query<{ id: string }>(
      // California, not the server's clock. tests/sqlClock.test.ts enforces this and
      // caught the first draft of these lines.
      `INSERT INTO disclosures
         (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
          for_provider_id, nurse_disclosure_sent_on, nurse_disclosure_method,
          complaint_contacts_sent_on)
       VALUES ($1, $2, 'test fixture', 'test', 'phone',
               (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, $3,
               CASE WHEN $4 THEN (now() AT TIME ZONE 'America/Los_Angeles')::date END,
               CASE WHEN $4 THEN 'phone' END,
               -- Migration 0047 gates the active transition on this as well, on the
               -- same flag: both sentences of 1812.533(b)(4) are owed to the same
               -- patient at the same moment, so one parameter arms or disarms both.
               CASE WHEN $4 THEN (now() AT TIME ZONE 'America/Los_Angeles')::date END)
       RETURNING id`,
      [input.caseId, tl!.id, input.providerId,
        input.nurseDisclosureDelivered !== false],
    );
    if (!disc) throw new Error('insertReferral: the disclosure did not insert');

    const [ref] = await tx.query<{ id: string }>(
      `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by, outcome,
                              outcome_at)
       VALUES ($1, $2, $3, $4, $5::referral_outcome,
               CASE WHEN $5::referral_outcome IS NULL THEN NULL ELSE now() END)
       RETURNING id`,
      [input.caseId, input.providerId, disc.id, input.referredBy ?? 'operator',
        input.outcome ?? null],
    );
    if (!ref) throw new Error('insertReferral: the referral did not insert');

    if (chapter7Applies(prov?.type as never, kase.care)) {
      const basis = feeBasisOf(kase.fee_pct)
        // A fixture with no fee on the case still gets a truthful sheet rather than a
        // silent NOT NULL failure three frames away from the test that caused it.
        ?? 'fee not recorded on the case (test fixture)';
      await tx.query(ASSIGNMENT_LOG_INSERT, [ref.id, basis, 'test', null]);
    }
    return ref.id;
  });
}

/**
 * A fee schedule with a posting date in the past. Fixtures only.
 *
 * Migration 0035 derives `posted_at := now()` because a caller-supplied posting date is
 * how § 1812.527's seven-day embargo was being satisfied by backdating — the nurse got
 * zero days of notice of a change to the maximum fee chargeable on their work. In
 * production there is no legitimate reason to say when a schedule was posted: it was
 * posted when the row was written.
 *
 * A test fixture is the exception, and it is a real one. A registry with a fee-schedule
 * history has schedules posted months ago and effective weeks ago, and three suites need
 * that shape to test what a provider sees of it — "keeps prior versions, so the terms at
 * the time are still knowable" cannot be written against a table whose oldest row is
 * seven days in the future.
 *
 * So the guard is stood down for the one statement and restored in `finally`, the way
 * `truncateAll` does for the TRUNCATE guards. In one place, documented, because the
 * alternative is three fixtures inventing the same `ALTER TABLE ... DISABLE TRIGGER` and
 * the third one forgetting to put it back.
 *
 * The embargo CHECK is NOT stood down: `effective_from >= posted_at::date + 7` still has
 * to hold, so a fixture cannot build a schedule that gave less notice than the statute
 * requires. Only the question of WHEN is relaxed, which is the part a fixture has a
 * legitimate answer to.
 */
export async function insertHistoricalFeeSchedule(
  handle: DbHandle,
  input: {
    version: number;
    maxFeePct: number;
    paymentTerms: string;
    body: string;
    /** Days before today, in California. Positive. */
    postedDaysAgo: number;
    /** Days from today, in California. May be negative for an already-effective one. */
    effectiveInDays: number;
  },
): Promise<string> {
  if (input.postedDaysAgo < 0) {
    throw new Error('insertHistoricalFeeSchedule: postedDaysAgo must be positive');
  }
  await handle.exec(`ALTER TABLE fee_schedules DISABLE TRIGGER trg_fee_schedule_guard`);
  try {
    const [row] = await handle.query<{ id: string }>(
      `INSERT INTO fee_schedules
         (version, max_fee_pct, payment_terms, body, posted_at, effective_from)
       VALUES ($1, $2, $3, $4,
               now() - ($5 || ' days')::interval,
               (now() AT TIME ZONE 'America/Los_Angeles')::date + ($6)::int)
       RETURNING id`,
      [input.version, input.maxFeePct, input.paymentTerms, input.body,
        String(input.postedDaysAgo), input.effectiveInDays],
    );
    if (!row) throw new Error('insertHistoricalFeeSchedule: nothing inserted');
    return row.id;
  } finally {
    await handle.exec(`ALTER TABLE fee_schedules ENABLE TRIGGER trg_fee_schedule_guard`);
  }
}
