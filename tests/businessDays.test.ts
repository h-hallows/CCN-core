import { describe, expect, it } from 'vitest';
import {
  addBusinessDays, caHolidaysForYear, isBusinessDay, isCaHoliday, writtenStatementDueOn,
} from '../src/domain/businessDays';
import { formatISODate, parseISODate } from '../src/domain/dates';

const plus = (iso: string, n: number) => formatISODate(addBusinessDays(parseISODate(iso), n));

describe('§ 7.2 business days', () => {
  it('Sat 24 Oct 2026 + 3 -> Wed 28 Oct 2026', () => {
    expect(plus('2026-10-24', 3)).toBe('2026-10-28');
  });
  it('Fri 23 Oct 2026 + 3 -> Wed 28 Oct 2026', () => {
    expect(plus('2026-10-23', 3)).toBe('2026-10-28');
  });
  it('Mon 26 Oct 2026 + 3 -> Thu 29 Oct 2026', () => {
    expect(plus('2026-10-26', 3)).toBe('2026-10-29');
  });
  it('Tue 24 Nov 2026 + 3 -> Tue 01 Dec 2026, skipping Thanksgiving and the day after', () => {
    expect(plus('2026-11-24', 3)).toBe('2026-12-01');
  });
});

describe('observed holidays', () => {
  it('observes Independence Day 2026 on Friday 3 July', () => {
    expect(caHolidaysForYear(2026)).toContain('2026-07-03');
    expect(isBusinessDay(parseISODate('2026-07-03'))).toBe(false);
  });
  it('includes Cesar Chavez Day', () => {
    expect(caHolidaysForYear(2027)).toContain('2027-03-31');
  });
  it('includes the day after Thanksgiving', () => {
    expect(caHolidaysForYear(2026)).toContain('2026-11-27');
  });
  it('includes Juneteenth', () => {
    // Gov. Code § 6700(a)(19), added by AB 1655. It was missing, so `isBusinessDay()`
    // returned true for 19 June — conservative where this module counts forward, and
    // not conservative wherever that predicate gates work instead.
    expect(caHolidaysForYear(2026)).toContain('2026-06-19');
    expect(isBusinessDay(parseISODate('2026-06-19'))).toBe(false);
    // 19 June 2027 is a Saturday, so it is observed on the Friday.
    expect(caHolidaysForYear(2027)).toContain('2027-06-18');
    expect(isBusinessDay(parseISODate('2027-06-18'))).toBe(false);
  });

  it('leaves Lincoln\'s Birthday out, pending counsel', () => {
    /*
     * Also in § 6700, and deliberately absent: whether it counts as a non-business day
     * under § 1812.5095(f) is a question for counsel, not for this file. Asserted so
     * that adding it is a decision somebody makes here rather than a side effect of
     * copying a holiday list, and so that the omission cannot be mistaken for the
     * oversight Juneteenth was.
     */
    expect(caHolidaysForYear(2026)).not.toContain('2026-02-12');
  });

  /*
   * MEMBERSHIP, NOT A COUNT. This asserted `toHaveLength(11)` for four years — so
   * adding Juneteenth turned the suite red for the wrong reason, and the right reason
   * (that the list was short by one) was the thing it could not say. A count also
   * passes while a holiday is wrong, as long as the total is right.
   */
  it('generates every holiday it claims to, for four years running', () => {
    const EXPECTED: Record<number, string[]> = {
      2026: ['2026-01-01', '2026-01-19', '2026-02-16', '2026-03-31', '2026-05-25',
        '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-11', '2026-11-26',
        '2026-11-27', '2026-12-25'],
      2027: ['2027-01-01', '2027-01-18', '2027-02-15', '2027-03-31', '2027-05-31',
        '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-11', '2027-11-25',
        '2027-11-26', '2027-12-24'],
      2028: ['2027-12-31', '2028-01-17', '2028-02-21', '2028-03-31', '2028-05-29',
        '2028-06-19', '2028-07-04', '2028-09-04', '2028-11-10', '2028-11-23',
        '2028-11-24', '2028-12-25'],
      2029: ['2029-01-01', '2029-01-15', '2029-02-19', '2029-03-30', '2029-05-28',
        '2029-06-19', '2029-07-04', '2029-09-03', '2029-11-12', '2029-11-22',
        '2029-11-23', '2029-12-25'],
    };
    for (const [year, dates] of Object.entries(EXPECTED)) {
      expect(caHolidaysForYear(Number(year)).sort(), `holidays for ${year}`)
        .toEqual([...dates].sort());
    }
  });

  it('observes a holiday that spills into the previous year', () => {
    /*
     * 1 January 2028 is a Saturday, so New Year's Day 2028 is observed on Friday 31
     * December 2027 — `caHolidaysForYear(2028)` emits `2027-12-31`.
     *
     * `isCaHoliday` looked the date up in `caHolidaysForYear(c.y)`, which for that
     * Friday is the 2027 set, and 2027's own list does not contain it. So it was a
     * business day, and a disclosure on Wednesday 29 December 2027 computed its written
     * statement due 3 January 2028 when the statute gives 4 January — a missed deadline
     * in the one calculation this module exists for. `holidayCache`, keyed on the year
     * asked for, then held the wrong answer for the life of the process.
     */
    expect(caHolidaysForYear(2028)).toContain('2027-12-31');
    expect(isCaHoliday(parseISODate('2027-12-31')),
      "31 December 2027 is New Year's Day observed").toBe(true);
    expect(isBusinessDay(parseISODate('2027-12-31'))).toBe(false);
  });

  it('counts across that boundary correctly', () => {
    // Wed 29 Dec 2027 + 3 business days: Thu 30, then Fri 31 is the observed holiday
    // and Sat/Sun are the weekend, so Mon 3 Jan and Tue 4 Jan.
    expect(writtenStatementDueOn('2027-12-29')).toBe('2028-01-04');
  });

  it('is not fooled by the cache when asked in either order', () => {
    // The cache is per-year and was the reason the bug persisted. Asking for the
    // neighbouring year first must not change the answer.
    expect(isCaHoliday(parseISODate('2027-06-18'))).toBe(true);
    expect(isCaHoliday(parseISODate('2027-12-31'))).toBe(true);
    expect(isCaHoliday(parseISODate('2028-01-17'))).toBe(true);
    expect(isCaHoliday(parseISODate('2027-12-30'))).toBe(false);
  });
});

describe('written statement deadline', () => {
  it('is three business days after the disclosure', () => {
    expect(writtenStatementDueOn('2026-10-24')).toBe('2026-10-28');
  });
  it('does not count the disclosure day itself', () => {
    expect(writtenStatementDueOn('2026-12-24')).toBe('2026-12-30');
  });
});
