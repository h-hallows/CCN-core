/**
 * T64 — published hours, and the posture behind them.
 *
 * The live site has no business hours anywhere while its FAQ implies weekend, holiday
 * and overnight availability. Google cannot see any of it, and neither can a visitor
 * deciding whether to telephone at nine at night — which for this buyer is most of them.
 *
 * PUBLISHING HOURS CREATES AN OBLIGATION, which is why the structure comes before the
 * sentence. "Calls answered seven days a week" is measurable:
 * `p50FirstContactHoursAfterHours` measures it and the claims register refuses to render
 * it until the measurement supports it. The tests below are about the two ways this could
 * publish something nobody chose — a default week, and a guessed interpretation of a
 * malformed value.
 */
import { describe, expect, it } from 'vitest';
import {
  afterHoursPosture, describeWeek, openingHoursSpecification, parseOpeningWeek, WEEKDAYS,
} from '../src/domain/hours';

describe('parsing a week', () => {
  it('reads the form a person would type', () => {
    const week = parseOpeningWeek('Mon-Fri 09:00-17:00; Sat 10:00-14:00');
    expect(week).toBeTruthy();
    expect(week!.Monday).toEqual({ opens: '09:00', closes: '17:00' });
    expect(week!.Friday).toEqual({ opens: '09:00', closes: '17:00' });
    expect(week!.Saturday).toEqual({ opens: '10:00', closes: '14:00' });
    expect(week!.Sunday, 'a day absent is closed').toBeUndefined();
  });

  it('returns null rather than a default week', () => {
    /*
     * THE ASSERTION THAT MATTERS MOST HERE. A default week would be this software
     * deciding when the business is open — a published figure nobody chose, which is the
     * § 1812.533(b)(1) problem in miniature and the whole subject of this work order.
     */
    expect(parseOpeningWeek(undefined)).toBeNull();
    expect(parseOpeningWeek('')).toBeNull();
    expect(parseOpeningWeek('   ')).toBeNull();
  });

  it('refuses a malformed value rather than interpreting it', () => {
    /*
     * Each of these is a plausible typo, and every one of them has a "reasonable"
     * reading. Guessing would publish hours nobody chose, and the operator would find
     * out from a visitor who arrived at the wrong time.
     */
    for (const bad of [
      'Mon-Fri 9-5',            // not 24-hour
      'Mon-Fri 09:00',          // no close
      'Monday 09:00-17:00',     // not the three-letter form
      'Mon-Fri 17:00-09:00',    // closes before it opens
      'Sat-Mon 09:00-17:00',    // wraps the week: weekend-plus-Monday, or a typo?
      'Mon-Xyz 09:00-17:00',    // not a day
      'Mon-Fri 25:00-26:00',    // not a time
    ]) {
      expect(parseOpeningWeek(bad), bad).toBeNull();
    }
  });

  it('accepts a single day and a list of clauses', () => {
    expect(parseOpeningWeek('Sat 10:00-14:00')!.Saturday).toBeTruthy();
    const three = parseOpeningWeek('Mon 09:00-17:00; Wed 09:00-17:00; Fri 10:00-15:00');
    expect(Object.keys(three!)).toEqual(['Monday', 'Wednesday', 'Friday']);
  });
});

describe('the structured-data form', () => {
  it('groups days that share a window', () => {
    /*
     * Grouped because that is what the vocabulary is for, and because seven
     * near-identical entries is how a reviewer stops reading structured data.
     */
    const spec = openingHoursSpecification(
      parseOpeningWeek('Mon-Fri 09:00-17:00; Sat 10:00-14:00')!,
    );
    expect(spec).toHaveLength(2);
    expect(spec[0]!.dayOfWeek).toHaveLength(5);
    expect(spec[0]!['@type']).toBe('OpeningHoursSpecification');
    expect(spec[1]!.dayOfWeek).toEqual(['Saturday']);
  });

  it('emits the days in week order, not in the order they were typed', () => {
    const spec = openingHoursSpecification(
      parseOpeningWeek('Fri 09:00-17:00; Mon 09:00-17:00')!,
    );
    expect(spec[0]!.dayOfWeek).toEqual(['Monday', 'Friday']);
  });

  it('emits nothing for an empty week', () => {
    expect(openingHoursSpecification({})).toEqual([]);
  });

  it('covers every weekday name schema.org uses', () => {
    // A typo in a day name would publish a window for a day that does not exist.
    const week = parseOpeningWeek('Mon-Sun 00:00-23:59')!;
    expect(Object.keys(week).sort()).toEqual([...WEEKDAYS].sort());
  });
});

describe('what a page says', () => {
  it('reads as a sentence, with a contiguous run as a span', () => {
    expect(describeWeek(parseOpeningWeek('Mon-Fri 09:00-17:00')))
      .toBe('Mon to Fri, 09:00 to 17:00');
  });

  it('lists days that are not contiguous', () => {
    expect(describeWeek(parseOpeningWeek('Mon 09:00-17:00; Wed 09:00-17:00')))
      .toBe('Mon and Wed, 09:00 to 17:00');
  });

  it('says nothing when there is nothing to say', () => {
    expect(describeWeek(null)).toBeNull();
    expect(describeWeek({})).toBeNull();
  });
});

describe('the after-hours posture', () => {
  it('is unfilled until the operator fills it', () => {
    /*
     * A fact about how the business is RUN, not a setting. The work order asks it as one
     * of its five open questions and names the failure mode: publishing a better answer
     * than the true one is what this whole exercise exists to prevent.
     */
    const posture = afterHoursPosture({});
    expect(posture.description).toBeNull();
    expect(posture.owner).toBe('operator');
    expect(posture.pending).toMatch(/not published yet/);
    expect(posture.pending, 'the pending text implies an answer')
      .not.toMatch(/seven days|24|always|any hour/i);
  });

  it('carries what was configured, when something was', () => {
    const posture = afterHoursPosture({
      AFTER_HOURS: 'Calls to the office divert to the operator until 9pm.',
    });
    expect(posture.description).toBe('Calls to the office divert to the operator until 9pm.');
  });

  it('treats a blank value as unfilled', () => {
    // A dashboard field saved empty is the ordinary way this is mis-set.
    expect(afterHoursPosture({ AFTER_HOURS: '  ' }).description).toBeNull();
  });
});
