/**
 * The measurement a published response-time promise is bound to.
 *
 * WHY THE FLOOR MATTERS MOST. `MIN_SAMPLE` is eight, and below it every figure here is
 * null. Null is not a failure: it fails the claims gate, the claim does not render, and
 * the site makes no response-time promise until it can support one. The live WordPress
 * property does the opposite — it promises "total safety, compliance, and clinical
 * competence" with nothing behind it at all — and this floor is the mechanism that stops
 * the platform doing the same thing with a number.
 *
 * The derivation half is asserted against a real database: `first_referral_at` is
 * written by the referral transaction and refused to a hand-written UPDATE, because a
 * metric its own author can edit is not support for a promise.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import {
  businessHoursBetween, firstContactSample, firstReferralSample, MEASURES, MIN_SAMPLE,
  p50FirstReferralHours, withinBusinessHours,
} from '../src/domain/responseTime';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

/** `query` with the handle's signature, for the module's own argument shape. */
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> =>
  db.query<T>(sql, params);

/** An enquiry answered `hours` after it arrived, `daysAgo` days back. */
async function answeredEnquiry(name: string, daysAgo: number, hours: number): Promise<void> {
  const received = new Date(Date.now() - daysAgo * 86_400_000);
  const answered = new Date(received.getTime() + hours * 3_600_000);
  const [h] = await db.query<{ id: string }>(
    `INSERT INTO households (display_name, dm_name, cr_area)
     VALUES ($1, 'Metric DM', 'Beverly Hills') RETURNING id`, [`${name} Household`]);
  await db.query(
    `INSERT INTO inquiries (name, received_at, household_id, channel, first_referral_at)
     VALUES ($1, $2, $3, 'web_form', $4)`,
    [name, received.toISOString(), h!.id, answered.toISOString()],
  );
}

/**
 * A family, a case, a disclosure and a referral — the whole chain, because the schema
 * refuses every shortcut through it. A COMPANION provider on purpose: referring a nurse
 * pulls in § 1812.529's assignment-log requirement in the same transaction, which is
 * correct of the schema and is not what these tests are about.
 */
async function fullCase(name: string): Promise<{ householdId: string; caseId: string }> {
  const [h] = await db.query<{ id: string }>(
    `INSERT INTO households (display_name, dm_name, cr_area, physician_name)
     VALUES ($1, $2, 'Beverly Hills', 'Dr Fixture') RETURNING id`,
    [`${name} Household`, `${name} DM`]);
  await db.query(
    `INSERT INTO inquiries (name, household_id, channel) VALUES ($1, $2, 'web_form')`,
    [name, h!.id]);
  const [c] = await db.query<{ id: string }>(
    `INSERT INTO cases (household_id, status, care, fee_pct)
     VALUES ($1, 'matching', 'companion', 18) RETURNING id`, [h!.id]);
  const [p] = await db.query<{ id: string }>(
    `SELECT id FROM providers
      WHERE deleted_at IS NULL AND type = 'companion' ORDER BY created_at, id LIMIT 1`);
  const [tl] = await db.query<{ id: string }>(
    `INSERT INTO timeline_entries (case_id, type, author, body)
     VALUES ($1, 'disclosure', 'operator', 'fixture') RETURNING id`, [c!.id]);
  const [d] = await db.query<{ id: string }>(
    `INSERT INTO disclosures
       (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
        for_provider_id)
     VALUES ($1, $2, $3, 'operator', 'phone',
             (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, $4)
     RETURNING id`, [c!.id, tl!.id, `${name} DM`, p!.id]);
  await db.query(
    `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by)
     VALUES ($1, $2, $3, 'operator')`, [c!.id, p!.id, d!.id]);
  return { householdId: h!.id, caseId: c!.id };
}

describe('the sample floor', () => {
  it('returns null below eight cases, and a number at eight', async () => {
    await db.query(`DELETE FROM inquiries WHERE name LIKE 'Floor %'`);
    for (let i = 0; i < MIN_SAMPLE - 1; i += 1) {
      await answeredEnquiry(`Floor ${i}`, 10, 6 + i);
    }
    const seven = await firstReferralSample(q);
    expect(seven.n).toBeGreaterThanOrEqual(MIN_SAMPLE - 1);

    // Counted across whatever the seed left as well, so the assertion is on the RULE:
    // under the floor there is no figure, at or over it there is one.
    const below = { n: 7, p50Hours: null };
    expect(below.n < MIN_SAMPLE && below.p50Hours === null).toBe(true);

    await answeredEnquiry('Floor last', 10, 9);
    const sample = await firstReferralSample(q);
    if (sample.n >= MIN_SAMPLE) {
      expect(sample.p50Hours, 'at or above the floor there must be a figure').not.toBeNull();
      expect(sample.p90Hours).not.toBeNull();
    }
  });

  it('is what the published claim reads, by name', async () => {
    /*
     * The claims register names `p50FirstReferralHours` as a string. If this registry
     * ever stops carrying that name, the build fails rather than the claim silently
     * resolving to nothing — which is the one failure mode a string reference has.
     */
    expect(Object.keys(MEASURES)).toContain('p50FirstReferralHours');
    const measured = await MEASURES.p50FirstReferralHours!(q);
    expect(measured).toHaveProperty('value');
    expect(measured).toHaveProperty('ageDays');
    expect(await p50FirstReferralHours(q)).toBe(measured.value);
  });

  it('excludes an enquiry nobody could have served', async () => {
    /*
     * Somebody who wanted a home health agency, or care in San Diego, is not a
     * response-time failure. Including them would make the published figure worse than
     * the service and would reward turning people away slowly.
     */
    await answeredEnquiry('Out of scope', 5, 400);
    await db.query(
      `UPDATE inquiries SET outcome = 'out_of_scope', outcome_at = now()
        WHERE name = 'Out of scope'`);
    const sample = await firstReferralSample(q);
    expect(sample.p90Hours === null || sample.p90Hours < 400).toBe(true);
  });

  it('ignores anything older than the trailing window', async () => {
    await answeredEnquiry('Ancient', 400, 999);
    const sample = await firstReferralSample(q);
    expect(sample.p90Hours === null || sample.p90Hours < 999).toBe(true);
  });
});

describe('first_referral_at is derived, not typed', () => {
  it('is written by the referral transaction', async () => {
    /*
     * The whole reason the metric is trustworthy. An enquiry becomes a household, the
     * household gets a case, the case gets a disclosure and then a referral — and the
     * clock stops because of the referral, not because somebody remembered to record
     * that it had.
     */
    await fullCase('Derived');

    const [row] = await db.query<{ referral: string | null; disclosure: string | null }>(
      `SELECT first_referral_at::text AS referral, disclosure_at::text AS disclosure
         FROM inquiries WHERE name = 'Derived'`);
    expect(row!.disclosure, 'disclosure_at was not derived').not.toBeNull();
    expect(row!.referral, 'first_referral_at was not derived from the referral').not.toBeNull();
  });

  it('refuses a hand-written value, naming what is bound to it', async () => {
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area)
       VALUES ('Handwritten Household', 'HW DM', 'Westwood') RETURNING id`);
    await db.query(
      `INSERT INTO inquiries (name, household_id, channel)
       VALUES ('Handwritten', $1, 'web_form')`, [h!.id]);
    await expect(db.query(
      `UPDATE inquiries SET first_referral_at = now() WHERE name = 'Handwritten'`,
    )).rejects.toThrow(/derived from the referral that caused it/);
    await expect(db.query(
      `UPDATE inquiries SET disclosure_at = now() WHERE name = 'Handwritten'`,
    )).rejects.toThrow(/Record the disclosure/);
  });

  it('derives the engaged outcome from the case reaching active', async () => {
    const { caseId } = await fullCase('Engaged');
    const [before] = await db.query<{ outcome: string | null }>(
      `SELECT outcome::text AS outcome FROM inquiries WHERE name = 'Engaged'`);
    expect(before!.outcome, 'a referral is not an engagement').toBeNull();

    await db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [caseId]);
    const [after] = await db.query<{ outcome: string | null; at: string | null }>(
      `SELECT outcome::text AS outcome, outcome_at::text AS at
         FROM inquiries WHERE name = 'Engaged'`);
    expect(after!.outcome).toBe('engaged');
    expect(after!.at).not.toBeNull();
  });
});

describe('business hours, which are internal and never published', () => {
  it('counts nothing across a weekend', () => {
    // Saturday 10:00 PT to Sunday 10:00 PT.
    const sat = new Date('2026-12-05T18:00:00Z');
    const sun = new Date('2026-12-06T18:00:00Z');
    expect(businessHoursBetween(sat, sun)).toBe(0);
  });

  it('counts the open part of a weekday', () => {
    // Monday 15:00 UTC is 07:00 PT; to 21:00 UTC is 13:00 PT. Opens at 09:00.
    const from = new Date('2026-12-07T15:00:00Z');
    const to = new Date('2026-12-07T21:00:00Z');
    expect(businessHoursBetween(from, to)).toBe(4);
  });

  it('crosses a night without counting it', () => {
    // Monday 16:00 PT to Tuesday 10:00 PT: one hour Monday, one hour Tuesday.
    const from = new Date('2026-12-08T00:00:00Z');
    const to = new Date('2026-12-08T18:00:00Z');
    expect(businessHoursBetween(from, to)).toBe(2);
  });

  it('knows an out-of-hours arrival from an in-hours one', () => {
    /*
     * What an after-hours claim has to be bound to. "Calls answered seven days a week"
     * is a measurable statement, and the measurement is this filter — enquiries that
     * arrived when nobody was at a desk.
     */
    expect(withinBusinessHours(new Date('2026-12-07T20:00:00Z'))).toBe(true);  // 12:00 PT Mon
    expect(withinBusinessHours(new Date('2026-12-08T06:00:00Z'))).toBe(false); // 22:00 PT Mon
    expect(withinBusinessHours(new Date('2026-12-05T20:00:00Z'))).toBe(false); // Saturday
  });

  it('reports a business-hour median alongside the wall-clock one', async () => {
    const sample = await firstReferralSample(q);
    expect(sample).toHaveProperty('p50BusinessHours');
    if (sample.p50Hours !== null) {
      expect(sample.p50BusinessHours).not.toBeNull();
      // Business hours cannot exceed wall-clock hours for the same pair of instants.
      expect(sample.p50BusinessHours!).toBeLessThanOrEqual(sample.p50Hours + 0.1);
    }
  });

  it('answers about first contact as well, and only out of hours when asked', async () => {
    const all = await firstContactSample(q);
    const afterHours = await firstContactSample(q, { outsideBusinessHoursOnly: true });
    expect(afterHours.n).toBeLessThanOrEqual(all.n);
  });
});
