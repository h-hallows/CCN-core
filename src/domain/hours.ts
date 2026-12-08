/**
 * Published hours, and the after-hours posture behind them — work order 04 T64.
 *
 * THE LIVE SITE HAS NO BUSINESS HOURS ANYWHERE, while its FAQ implies weekend, holiday
 * and overnight availability. Google cannot see any of it, and neither can a visitor
 * deciding whether to telephone at nine at night — which, for a service whose buyers
 * are managing a discharge, is most of them.
 *
 * PUBLISHING HOURS CREATES AN OBLIGATION, which is the whole reason this is a module
 * rather than a line of copy. "Calls answered seven days a week" is a measurable
 * statement: § 1812.533(b)(1) attaches to it, `p50FirstContactHoursAfterHours` measures
 * it, and the claims register refuses to render it until the measurement supports it.
 * So the structure comes first and the sentence comes after.
 *
 * WHAT NOBODY HAS SUPPLIED, AND WHY IT IS A `pending` RATHER THAN A GUESS. The real
 * after-hours posture — who answers at two in the morning, how fast, and what happens
 * if they do not — is a fact about how the business is run. The work order asks it as
 * one of its five open questions and says the failure mode plainly: publishing a better
 * answer than the true one is what this whole exercise exists to prevent. So the
 * structure is here, the hours are configurable, and the after-hours line is unfilled
 * until the operator fills it.
 */

/** A day of the week, as `openingHoursSpecification` names them. */
export const WEEKDAYS = [
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export interface OpeningWindow {
  /** `HH:MM`, 24-hour, California time. */
  opens: string;
  closes: string;
}

/** The week, with a day absent meaning closed rather than unknown. */
export type OpeningWeek = Partial<Record<Weekday, OpeningWindow>>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Parse `BUSINESS_HOURS` from the environment, or return null.
 *
 * FORMAT: `Mon-Fri 09:00-17:00; Sat 10:00-14:00`. Written for a person to type into a
 * dashboard field rather than as JSON, because the person typing it is the operator and
 * a malformed brace would silently withhold the hours from every page.
 *
 * Null rather than a default. A default week would be this software deciding when the
 * business is open, which is the § 1812.533(b)(1) problem in miniature: a published
 * figure nobody chose.
 */
export function parseOpeningWeek(raw: string | undefined): OpeningWeek | null {
  const text = raw?.trim();
  if (!text) return null;

  const week: OpeningWeek = {};
  for (const clause of text.split(';')) {
    const part = clause.trim();
    if (!part) continue;
    const match = /^([A-Za-z]{3})(?:\s*-\s*([A-Za-z]{3}))?\s+(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/
      .exec(part);
    if (!match) return null;

    const [, from, to, opens, closes] = match;
    if (!TIME.test(opens!) || !TIME.test(closes!)) return null;
    if (closes! <= opens!) return null;

    const startIndex = WEEKDAYS.findIndex((d) => d.startsWith(from!));
    if (startIndex === -1) return null;
    const endIndex = to ? WEEKDAYS.findIndex((d) => d.startsWith(to)) : startIndex;
    if (endIndex === -1) return null;

    /*
     * Wrapping ranges are refused rather than interpreted. `Sat-Mon` is either a
     * weekend-plus-Monday or a typo, and guessing which one would publish hours nobody
     * chose — the thing this module exists to avoid.
     */
    if (endIndex < startIndex) return null;

    for (let i = startIndex; i <= endIndex; i += 1) {
      week[WEEKDAYS[i]!] = { opens: opens!, closes: closes! };
    }
  }
  return Object.keys(week).length > 0 ? week : null;
}

export interface OpeningHoursSpecification {
  '@type': 'OpeningHoursSpecification';
  dayOfWeek: string[];
  opens: string;
  closes: string;
}

/**
 * The week as schema.org wants it: one entry per distinct window, with the days grouped.
 *
 * Grouped rather than one entry per day, because that is what the vocabulary is for and
 * because seven near-identical entries is how a reviewer stops reading structured data.
 */
export function openingHoursSpecification(week: OpeningWeek): OpeningHoursSpecification[] {
  const byWindow = new Map<string, string[]>();
  for (const day of WEEKDAYS) {
    const window = week[day];
    if (!window) continue;
    const key = `${window.opens}-${window.closes}`;
    byWindow.set(key, [...(byWindow.get(key) ?? []), day]);
  }
  return [...byWindow.entries()].map(([key, days]) => {
    const [opens, closes] = key.split('-');
    return {
      '@type': 'OpeningHoursSpecification' as const,
      dayOfWeek: days,
      opens: opens!,
      closes: closes!,
    };
  });
}

/** What a page says about the week, or null while nobody has configured one. */
export function describeWeek(week: OpeningWeek | null): string | null {
  if (!week) return null;
  const spec = openingHoursSpecification(week);
  if (spec.length === 0) return null;
  const say = (entry: OpeningHoursSpecification): string => {
    const days = entry.dayOfWeek;
    const span = days.length > 2 && isContiguous(days)
      ? `${short(days[0]!)} to ${short(days[days.length - 1]!)}`
      : days.map(short).join(' and ');
    return `${span}, ${entry.opens} to ${entry.closes}`;
  };
  return spec.map(say).join('; ');
}

function short(day: string): string {
  return day.slice(0, 3);
}

function isContiguous(days: string[]): boolean {
  const indexes = days.map((d) => WEEKDAYS.indexOf(d as Weekday));
  return indexes.every((n, i) => i === 0 || n === indexes[i - 1]! + 1);
}

/**
 * The after-hours posture, which is a fact about the business and not a setting.
 *
 * Returned as unfilled rather than as a sentence, so the page prints a marked block
 * naming who has to answer it — exactly as the privacy notice does with its five
 * commitments. The work order asks this as one of its open questions: not what the FAQ
 * implies, but what actually happens when the telephone rings at two in the morning.
 */
export interface AfterHoursPosture {
  /** The configured description, or null. */
  description: string | null;
  /** Who has to supply it. Nobody else may. */
  owner: 'operator';
  /** What the page says while it is unfilled. */
  pending: string;
}

export function afterHoursPosture(env: {
  AFTER_HOURS?: string | undefined;
}): AfterHoursPosture {
  const description = env.AFTER_HOURS?.trim() || null;
  return {
    description,
    owner: 'operator',
    pending:
      'What happens outside these hours is not published yet. It is a question about how '
      + 'the service is actually run — who answers, how quickly, and what happens if they '
      + 'cannot — and it will be stated here once it is settled rather than implied.',
  };
}
