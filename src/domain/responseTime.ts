/**
 * How long a family waits, measured rather than promised.
 *
 * WHY THIS IS A MODULE AND NOT A QUERY IN A SCREEN. The claims register binds a public
 * sentence — "a nurse or caregiver introduced within 24 hours" — to
 * `p50FirstReferralHours`, by name. The build resolves that name and refuses to ship the
 * sentence if the number does not support it. So this function is not a dashboard
 * figure; it is the thing standing between a promise and a regulator, and it belongs
 * where it can be tested without a browser.
 *
 * THE SAMPLE FLOOR IS THE DESIGN. `MIN_SAMPLE` is eight, and below it this returns null
 * rather than a number. A median of three cases is not support for a public promise, and
 * null is not a failure here — it fails the claims gate, the claim does not render, and
 * the site simply makes no response-time promise until it can. That is the opposite of
 * what the live WordPress property does, and it is the whole point of the register.
 *
 * WALL-CLOCK, NOT BUSINESS HOURS, for anything published. A family discharging a parent
 * on a Saturday does not experience business hours, and a promise measured in business
 * hours while the reader counts in real ones is a promise that is false in the only
 * units they have. The business-hour figure is computed too, because it is the one an
 * operator can act on — if the wall-clock p50 is bad and the business-hour p50 is good,
 * the answer is cover, not speed — and it is labelled as internal wherever it appears.
 *
 * `out_of_scope` IS EXCLUDED. Somebody who wanted a home health agency, or care in San
 * Diego, is not a response-time failure; including them would make the published figure
 * worse than the service and would reward turning people away slowly.
 */
import { civilLA, formatISODate } from './dates';
import { isBusinessDay } from './businessDays';

/** Below this many cases, there is no measurement. See the note above. */
export const MIN_SAMPLE = 8;

/** The window every published figure is drawn from. */
export const TRAILING_DAYS = 90;

/** The hours an enquiry can be answered within by a person at a desk. */
export const BUSINESS_HOURS = { startHour: 9, endHour: 17 } as const;

export interface ResponseSample {
  /** How many cases are behind the figures. */
  n: number;
  /** Wall-clock hours, the median. Null below the sample floor. */
  p50Hours: number | null;
  /** Wall-clock hours, the ninetieth percentile. Null below the sample floor. */
  p90Hours: number | null;
  /** Business hours, the median. Internal only — never published. */
  p50BusinessHours: number | null;
  /** How many days old the newest measured case is, for the staleness gate. */
  ageDays: number | null;
}

type Query = <T = Record<string, unknown>>(
  sql: string, params?: unknown[],
) => Promise<T[]>;

interface Pair { received: Date; answered: Date }

/**
 * Business hours between two instants, in California.
 *
 * Deliberately simple and deliberately conservative: whole business days between the two
 * dates contribute the full window, and the first and last day contribute the part of
 * the window they overlap. It is not a scheduling engine and does not need to be — the
 * figure it produces is read by one operator deciding whether a bad wall-clock median is
 * a speed problem or a cover problem.
 *
 * `isBusinessDay` is the same helper the three-business-day written statement uses, so a
 * state holiday is a holiday in both places. That mattered once already: it returned
 * true for a holiday in 2023 and a written statement was counted as on time.
 */
export function businessHoursBetween(from: Date, to: Date): number {
  if (to <= from) return 0;
  const { startHour, endHour } = BUSINESS_HOURS;
  const dayLength = endHour - startHour;
  let total = 0;

  // Walk California days, not UTC days: the boundary that matters is the one the office
  // keeps, and at 5pm Pacific the UTC date is already tomorrow.
  const cursor = new Date(from.getTime());
  for (let guard = 0; guard < 400; guard += 1) {
    const civil = civilLA(cursor);
    const iso = formatISODate(civil);
    if (isBusinessDay(civil)) {
      const open = laInstantAt(iso, startHour);
      const close = laInstantAt(iso, endHour);
      const start = from > open ? from : open;
      const end = to < close ? to : close;
      if (end > start) total += (end.getTime() - start.getTime()) / 3_600_000;
    }
    const nextDay = laInstantAt(iso, 24);
    if (nextDay >= to) break;
    cursor.setTime(nextDay.getTime());
    if (total > dayLength * 400) break;
  }
  return Math.round(total * 10) / 10;
}

/**
 * An instant at a given hour of a California day.
 *
 * Built by asking what offset that date has rather than assuming one: Los Angeles is
 * -08:00 for part of the year and -07:00 for the rest, and a fixed offset makes every
 * figure in this module an hour wrong for eight months.
 */
function laInstantAt(isoDate: string, hour: number): Date {
  const noonUtc = new Date(`${isoDate}T12:00:00Z`);
  const offsetMinutes = laOffsetMinutes(noonUtc);
  return new Date(Date.UTC(
    Number(isoDate.slice(0, 4)), Number(isoDate.slice(5, 7)) - 1,
    Number(isoDate.slice(8, 10)), hour, 0, 0,
  ) + offsetMinutes * 60_000);
}

function laOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', timeZoneName: 'longOffset',
  }).formatToParts(at);
  const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-08:00';
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!m) return 480;
  const sign = m[1] === '-' ? 1 : -1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  const value = low === high
    ? sorted[low]!
    : sorted[low]! + (sorted[high]! - sorted[low]!) * (index - low);
  return Math.round(value * 10) / 10;
}

function summarise(pairs: Pair[]): ResponseSample {
  const n = pairs.length;
  if (n < MIN_SAMPLE) {
    return { n, p50Hours: null, p90Hours: null, p50BusinessHours: null, ageDays: ageOf(pairs) };
  }
  const wall = pairs
    .map((p) => (p.answered.getTime() - p.received.getTime()) / 3_600_000)
    .sort((a, b) => a - b);
  const business = pairs
    .map((p) => businessHoursBetween(p.received, p.answered))
    .sort((a, b) => a - b);
  return {
    n,
    p50Hours: percentile(wall, 0.5),
    p90Hours: percentile(wall, 0.9),
    p50BusinessHours: percentile(business, 0.5),
    ageDays: ageOf(pairs),
  };
}

function ageOf(pairs: Pair[]): number | null {
  if (pairs.length === 0) return null;
  const newest = Math.max(...pairs.map((p) => p.answered.getTime()));
  return (Date.now() - newest) / 86_400_000;
}

const FIRST_REFERRAL_SQL = `
  SELECT received_at, first_referral_at
    FROM inquiries
   WHERE first_referral_at IS NOT NULL
     AND received_at > now() - ($1 || ' days')::interval
     AND (outcome IS NULL OR outcome <> 'out_of_scope')
   ORDER BY received_at DESC, id`;

/** The trailing-window sample behind every published response-time figure. */
export async function firstReferralSample(
  query: Query, trailingDays = TRAILING_DAYS,
): Promise<ResponseSample> {
  const rows = await query<{ received_at: string | Date; first_referral_at: string | Date }>(
    FIRST_REFERRAL_SQL, [String(trailingDays)],
  );
  return summarise(rows.map((r) => ({
    received: new Date(r.received_at as string),
    answered: new Date(r.first_referral_at as string),
  })));
}

/**
 * The median wall-clock hours from enquiry to first introduction, or null.
 *
 * Null is the correct answer below the sample floor, and it is what the claims gate
 * reads: the sentence does not render, and the site makes no promise it cannot support.
 */
export async function p50FirstReferralHours(
  query: Query, trailingDays = TRAILING_DAYS,
): Promise<number | null> {
  return (await firstReferralSample(query, trailingDays)).p50Hours;
}

const FIRST_CONTACT_SQL = `
  SELECT received_at, first_contact_at
    FROM inquiries
   WHERE first_contact_at IS NOT NULL
     AND received_at > now() - ($1 || ' days')::interval
     AND (outcome IS NULL OR outcome <> 'out_of_scope')
   ORDER BY received_at DESC, id`;

/**
 * First human response, with the option to ask only about enquiries that arrived outside
 * business hours — which is the measurement an after-hours claim has to be bound to.
 *
 * The filter is applied here rather than in SQL because "outside business hours" is a
 * California-calendar question, holidays included, and that judgement already lives in
 * `isBusinessDay`. Doing it in SQL would be a second implementation of the holiday list.
 */
export async function firstContactSample(
  query: Query,
  opts: { outsideBusinessHoursOnly?: boolean; trailingDays?: number } = {},
): Promise<ResponseSample> {
  const rows = await query<{ received_at: string | Date; first_contact_at: string | Date }>(
    FIRST_CONTACT_SQL, [String(opts.trailingDays ?? TRAILING_DAYS)],
  );
  let pairs: Pair[] = rows.map((r) => ({
    received: new Date(r.received_at as string),
    answered: new Date(r.first_contact_at as string),
  }));
  if (opts.outsideBusinessHoursOnly) {
    pairs = pairs.filter((p) => !withinBusinessHours(p.received));
  }
  return summarise(pairs);
}

/** True when this instant falls inside a California business day's open window. */
export function withinBusinessHours(at: Date): boolean {
  const civil = civilLA(at);
  if (!isBusinessDay(civil)) return false;
  const iso = formatISODate(civil);
  const open = laInstantAt(iso, BUSINESS_HOURS.startHour);
  const close = laInstantAt(iso, BUSINESS_HOURS.endHour);
  return at >= open && at < close;
}

export async function p50FirstContactHoursAfterHours(
  query: Query, trailingDays = TRAILING_DAYS,
): Promise<number | null> {
  return (await firstContactSample(
    query, { outsideBusinessHoursOnly: true, trailingDays })).p50Hours;
}

/**
 * The measurement registry: the names a claim binding may use.
 *
 * A claim names its measurement as a STRING, which is what keeps the register
 * inspectable by a script and a reviewer — and the cost of a string reference is a typo
 * that nothing catches. This is the one place that cost is paid: an unknown name fails
 * the build, and `tests/claims.test.ts` asserts every registered name is here.
 */
export const MEASURES: Record<
  string, (query: Query) => Promise<{ value: number | null; ageDays: number | null }>
> = {
  p50FirstReferralHours: async (query) => {
    const s = await firstReferralSample(query);
    return { value: s.p50Hours, ageDays: s.ageDays };
  },
  p90FirstReferralHours: async (query) => {
    const s = await firstReferralSample(query);
    return { value: s.p90Hours, ageDays: s.ageDays };
  },
  p50FirstContactHoursAfterHours: async (query) => {
    const s = await firstContactSample(query, { outsideBusinessHoursOnly: true });
    return { value: s.p50Hours, ageDays: s.ageDays };
  },
};
