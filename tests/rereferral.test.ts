/**
 * What happens when the match is wrong, and why it is not "we will replace them".
 *
 * I4 says the registry cannot end a household–provider relationship, and that is one of
 * the nine factors. So the commitment a family can be given is the one the registry can
 * lawfully keep: if the match is not working, further candidates inside the window at no
 * additional referral fee. The household ends its own arrangement.
 *
 * `T61.no-fee-in-window` is the test the published claim `service.rereferral-14d` is
 * bound to. The sentence and the rule cannot diverge, because the build resolves the
 * binding and refuses the sentence if this test is not here.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';

let db: DbHandle;
let caseId: string;
let firstReferralAt: string;

beforeAll(async () => {
  db = await seededDb();
  const [row] = await db.query<{ case_id: string; at: string }>(
    `SELECT r.case_id, min(r.referred_at)::text AS at
       FROM referrals r GROUP BY r.case_id ORDER BY r.case_id LIMIT 1`);
  caseId = row!.case_id;
  firstReferralAt = row!.at;
});

describe('the window', () => {
  it('T61.no-fee-in-window: a request inside the window cannot carry a fee', async () => {
    /*
     * The assertion the public sentence is bound to. Driven at the database, because the
     * sentence promises a behaviour of the business and an application-level check is a
     * promise about one code path.
     */
    const inside = new Date(new Date(firstReferralAt).getTime() + 3 * 86_400_000);
    await expect(db.query(
      `INSERT INTO rereferral_requests (case_id, requested_at, requested_by, reason, fee_charged)
       VALUES ($1, $2, 'household', 'It was not a good fit for my mother.', true)`,
      [caseId, inside.toISOString()],
    )).rejects.toThrow(/no additional referral fee/);
  });

  it('accepts the request itself, free, inside the window', async () => {
    const inside = new Date(new Date(firstReferralAt).getTime() + 3 * 86_400_000);
    await db.query(
      `INSERT INTO rereferral_requests (case_id, requested_at, requested_by, reason)
       VALUES ($1, $2, 'household', 'Hours did not work out.')`,
      [caseId, inside.toISOString()]);
    const [row] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM rereferral_requests WHERE case_id = $1`, [caseId]);
    expect(row!.n).toBeGreaterThan(0);
  });

  it('permits a fee outside the window, which is what makes the window mean something', async () => {
    const outside = new Date(new Date(firstReferralAt).getTime() + 60 * 86_400_000);
    await db.query(
      `INSERT INTO rereferral_requests (case_id, requested_at, requested_by, fee_charged)
       VALUES ($1, $2, 'operator', true)`,
      [caseId, outside.toISOString()]);
    const [row] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM rereferral_requests
        WHERE case_id = $1 AND fee_charged`, [caseId]);
    expect(row!.n).toBe(1);
  });

  it('refuses a fee on a case nobody was ever introduced to', async () => {
    /*
     * "Additional referral fee" can only mean additional to a referral that happened.
     * A re-referral fee on a family who met nobody is a different problem, and refusing
     * it here is cheaper than discovering it on an invoice.
     */
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area)
       VALUES ('No Referral Household', 'NR DM', 'Malibu') RETURNING id`);
    const [c] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care, fee_pct)
       VALUES ($1, 'matching', 'companion', 18) RETURNING id`, [h!.id]);
    await expect(db.query(
      `INSERT INTO rereferral_requests (case_id, requested_by, fee_charged)
       VALUES ($1, 'operator', true)`, [c!.id],
    )).rejects.toThrow(/no first introduction on the record/);
  });

  it('keeps the window inside a sane range', async () => {
    await expect(db.query(
      `UPDATE cases SET rereferral_window_days = 0 WHERE id = $1`, [caseId],
    )).rejects.toThrow(/rereferral_window_sane|check constraint/i);
    await expect(db.query(
      `UPDATE cases SET rereferral_window_days = 400 WHERE id = $1`, [caseId],
    )).rejects.toThrow(/rereferral_window_sane|check constraint/i);
  });
});

describe('the reason goes nowhere near the provider', () => {
  it('has no provider policy at all, which is the refusal', async () => {
    /*
     * The absence of a policy on a FORCEd table is a refusal, and that is the enforcement
     * rather than an omission: a provider role reaching this table would be reading what
     * a family said about working with them, which is the § 687.2(e) problem I7 exists
     * for.
     */
    const policies = await db.query<{ policyname: string; qual: string | null }>(
      `SELECT policyname, qual FROM pg_policies
        WHERE schemaname = current_schema() AND tablename = 'rereferral_requests'`);
    expect(policies.length, 'the table has no policies, so it is not FORCEd correctly')
      .toBeGreaterThan(0);
    for (const p of policies) {
      expect(p.policyname, 'a provider-facing policy on the reason').not.toMatch(/provider/i);
      expect(p.qual ?? '', 'a policy keyed on the provider role').not.toMatch(/'provider'/);
    }
    const [forced] = await db.query<{ forced: boolean }>(
      `SELECT relforcerowsecurity AS forced FROM pg_class
        WHERE relname = 'rereferral_requests'`);
    expect(forced!.forced).toBe(true);
  });

  it('is out of the matcher\'s reach', async () => {
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      const [row] = await db.query<{ ok: boolean }>(
        `SELECT has_table_privilege('ccn_match', 'rereferral_requests', $1) AS ok`,
        [privilege]);
      expect(row!.ok, `ccn_match has ${privilege} on rereferral_requests`).toBe(false);
    }
  });

  it('has no column that would turn a reason into a rating', async () => {
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'rereferral_requests'`);
    const names = cols.map((c) => c.column_name);
    for (const forbidden of [
      'provider_id', 'reason_code', 'reason_category', 'rating', 'score', 'fault',
    ]) {
      expect(names, `rereferral_requests.${forbidden} is a provider rating`)
        .not.toContain(forbidden);
    }
  });

  it('is aggregated by nothing in this package', () => {
    /*
     * The side door, swept rather than promised. A `GROUP BY` over this table joined to
     * a provider is the shape that defeats I7, and it would look innocent in a report
     * module — so the rule is that no SQL anywhere in this package groups or counts it.
     */
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry.startsWith('.')) continue;
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|mjs|sql)$/.test(entry)) files.push(path);
      }
    };
    walk(join(import.meta.dirname, '..', 'src'));
    walk(join(import.meta.dirname, '..', 'migrations'));

    const offenders = files.filter((f) => {
      const text = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*(--|\/\/|\*).*$/gm, '');
      return /rereferral_requests/i.test(text)
        && /(count\s*\(|GROUP\s+BY|avg\s*\(|array_agg)/i.test(text);
    }).map((f) => f.replace(join(import.meta.dirname, '..'), ''));
    expect(
      offenders,
      'something aggregates the re-referral reasons. Per provider that is a performance '
      + 'rating, which is I7 defeated through a side door.',
    ).toEqual([]);
  });
});
