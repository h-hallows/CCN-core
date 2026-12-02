/**
 * California business-day arithmetic. Spec § 4.5.
 *
 * Load-bearing: this computes the § 1812.5095(f) three-business-day deadline for the
 * written statement that must follow an oral disclosure. Getting it wrong is a missed
 * statutory deadline, at $2,500 per violation under § 1812.5095(k).
 *
 * Holidays are generated rather than pasted in, so the table never silently runs out.
 * Observed dates, not nominal: a California state holiday falling on a Saturday is
 * observed the preceding Friday, and one falling on a Sunday the following Monday.
 * 4 July 2026 is a Saturday and is observed Friday 3 July 2026.
 */
import { addDays, type CivilDate, formatISODate, parseISODate, weekday } from './dates';

/** nth (1-based) `dow` of a month. */
function nthWeekdayOfMonth(y: number, m: number, dow: number, n: number): CivilDate {
  const first: CivilDate = { y, m, d: 1 };
  const shift = (dow - weekday(first) + 7) % 7;
  return addDays(first, shift + (n - 1) * 7);
}

function lastWeekdayOfMonth(y: number, m: number, dow: number): CivilDate {
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last: CivilDate = { y, m, d: lastDay };
  return addDays(last, -((weekday(last) - dow + 7) % 7));
}

/** Saturday -> preceding Friday, Sunday -> following Monday. Fixed-date holidays only. */
function observed(c: CivilDate): CivilDate {
  const w = weekday(c);
  if (w === 6) return addDays(c, -1);
  if (w === 0) return addDays(c, 1);
  return c;
}

/**
 * California state holidays for one year, as observed ISO dates.
 *
 * Cesar Chavez Day (31 March) is included — it is a California holiday and is easy to
 * miss when porting a generic US holiday list. Juneteenth (19 June) was NOT, and that
 * is the same mistake: Gov. Code § 6700(a)(19), added by AB 1655 and effective from
 * 2023. `isBusinessDay()` returned true for it.
 *
 * The direction of that error was conservative where this module counts forward — a
 * missing holiday makes a deadline earlier than the statute allows, so the written
 * statement went out sooner. It was not conservative wherever `isBusinessDay()` gates
 * work rather than counting, which is the reason to fix it rather than note it.
 *
 * LINCOLN'S BIRTHDAY (12 February) IS DELIBERATELY ABSENT. It is in § 6700 as well, and
 * whether it is a holiday for the purpose of counting "business days" under
 * § 1812.5095(f) is a question for counsel rather than for this file: it is a state
 * holiday on which much of California's private sector works, and including it moves
 * every February deadline a day later than a court might. COUNSEL.md carries the
 * question. Adding it later is one line here and a membership assertion in the test.
 */
export function caHolidaysForYear(y: number): string[] {
  const thanksgiving = nthWeekdayOfMonth(y, 11, 4, 4);          // 4th Thursday, November
  const dates: CivilDate[] = [
    observed({ y, m: 1, d: 1 }),                                // New Year's Day
    nthWeekdayOfMonth(y, 1, 1, 3),                              // MLK Day
    nthWeekdayOfMonth(y, 2, 1, 3),                              // Presidents' Day
    observed({ y, m: 3, d: 31 }),                               // Cesar Chavez Day
    lastWeekdayOfMonth(y, 5, 1),                                // Memorial Day
    observed({ y, m: 6, d: 19 }),                               // Juneteenth, § 6700(a)(19)
    observed({ y, m: 7, d: 4 }),                                // Independence Day
    nthWeekdayOfMonth(y, 9, 1, 1),                              // Labor Day
    observed({ y, m: 11, d: 11 }),                              // Veterans Day
    thanksgiving,
    addDays(thanksgiving, 1),                                   // Day after Thanksgiving
    observed({ y, m: 12, d: 25 }),                              // Christmas
  ];
  return dates.map(formatISODate);
}

const holidayCache = new Map<number, Set<string>>();

/**
 * The observed holidays that fall IN year `y`, wherever they are generated from.
 *
 * A holiday can be observed in a different year from the one it belongs to. 1 January
 * 2028 is a Saturday, so New Year's Day 2028 is observed on Friday 31 December 2027 —
 * `caHolidaysForYear(2028)` emits `2027-12-31`.
 *
 * `isCaHoliday` looked the date up in `caHolidaysForYear(c.y)`, which for 31 December
 * 2027 is the 2027 set, and 2027's own list does not contain it. So that Friday was a
 * business day: a disclosure given on Wednesday 29 December 2027 computed its written
 * statement due 3 January 2028 when the statute gives 4 January. A missed deadline, in
 * the one calculation this module exists for, on a date four years out and arriving.
 *
 * `holidayCache` made it worse by being right: keyed on the year asked for, it cached
 * the wrong answer for the life of the process.
 *
 * So the set for a year is built from that year's generated list and the NEXT year's,
 * filtered to the dates that land in it.
 *
 * Next year's only, and the asymmetry is worth stating because the first draft included
 * the previous year's too and a sabotage proved that term dead. Every generator here
 * either stays inside its month or shifts by one day away from a year boundary — the one
 * exception is New Year's Day, and it shifts BACKWARD: 1 January on a Saturday is
 * observed on 31 December of the year before, while 1 January on a Sunday is observed on
 * 2 January, still inside its own year. So a holiday can spill out of a year's list into
 * the year before it and never into the year after. A `caHolidaysForYear(y - 1)` term
 * cannot contribute a date in year `y`, and keeping one would be a line no test could
 * justify.
 */
function observedIn(y: number): Set<string> {
  const prefix = `${String(y).padStart(4, '0')}-`;
  const all = [...caHolidaysForYear(y), ...caHolidaysForYear(y + 1)];
  return new Set(all.filter((d) => d.startsWith(prefix)));
}

export function isCaHoliday(c: CivilDate): boolean {
  let set = holidayCache.get(c.y);
  if (!set) {
    set = observedIn(c.y);
    holidayCache.set(c.y, set);
  }
  return set.has(formatISODate(c));
}

export function isBusinessDay(c: CivilDate): boolean {
  const w = weekday(c);
  return w !== 0 && w !== 6 && !isCaHoliday(c);
}

/**
 * `n` California business days after `from`. The start day is never counted, whether or
 * not it is itself a business day — three business days after a Friday is the following
 * Wednesday, and so is three business days after that Saturday.
 */
export function addBusinessDays(from: CivilDate, n: number): CivilDate {
  if (n < 0) throw new Error('addBusinessDays expects a non-negative count');
  let d = from;
  let added = 0;
  while (added < n) {
    d = addDays(d, 1);
    if (isBusinessDay(d)) added++;
  }
  return d;
}

/** The § 1812.5095(f) deadline: three California business days after the disclosure. */
export const WRITTEN_STATEMENT_BUSINESS_DAYS = 3;

export function writtenStatementDueOn(disclosedOnISO: string): string {
  return formatISODate(
    addBusinessDays(parseISODate(disclosedOnISO), WRITTEN_STATEMENT_BUSINESS_DAYS),
  );
}
