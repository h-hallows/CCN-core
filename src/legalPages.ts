/**
 * T50 — a legal page with no effective date is not the document anybody assumes it is.
 *
 * WHY THIS IS A GATE AND NOT A CONVENTION. Terms of service and a privacy notice are the
 * two documents a court reads to characterise a relationship, and marketing copy can be
 * argued as puffery where terms cannot. A terms page with no effective date cannot be
 * shown to have applied on the day something happened, which is the only question it
 * will ever be asked. A privacy notice with no review date is a set of promises about
 * data handling that may describe a system two rewrites ago.
 *
 * The live WordPress property is the case: its terms page has no terms, and it describes
 * "wound assessment and dressing changes" and "infusion therapy and catheter management"
 * as the entity's own services. Nobody would list that as a marketing problem.
 *
 * WHAT FAILS AND WHAT WARNS. A missing or unparseable date fails the production build —
 * the page must not ship at all. A `lastReviewed` older than a year warns, because a
 * year-old review of a notice nothing has changed is a diligence matter rather than a
 * defect, and a build that refused it would stop a deployment for a reason the deployer
 * cannot fix in the moment.
 */

export interface LegalPage {
  /** The route it is served at, for the message. */
  route: string;
  /** The day these terms took effect. ISO, and in the past. */
  effectiveDate: string;
  /** The day somebody last read it against the system it describes. ISO. */
  lastReviewed: string;
}

export interface LegalFreshness {
  failures: string[];
  warnings: string[];
}

/** A year. The interval a notice can go unread before it is worth saying so. */
export const REVIEW_INTERVAL_DAYS = 365;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Check every legal page's dates.
 *
 * `now` is a parameter so the rule is testable without waiting a year, and because
 * "today" on a build machine is UTC — a page reviewed this morning in California is not
 * stale tonight, and a rule that could say so would be wrong once a day.
 */
export function checkLegalFreshness(
  pages: readonly LegalPage[],
  now = new Date(),
): LegalFreshness {
  const failures: string[] = [];
  const warnings: string[] = [];

  if (pages.length === 0) {
    failures.push(
      'no legal pages are declared at all. If this application serves terms or a privacy '
      + 'notice, they belong in the list this gate reads; if it serves neither, that is '
      + 'the finding.',
    );
  }

  for (const page of pages) {
    for (const [field, value] of [
      ['effectiveDate', page.effectiveDate], ['lastReviewed', page.lastReviewed],
    ] as const) {
      if (!value || !ISO_DATE.test(value)) {
        failures.push(
          `${page.route}: ${field} is "${value}", which is not a date. A legal page `
          + 'without one cannot be shown to have applied on any particular day, which is '
          + 'the only question it will be asked.',
        );
        continue;
      }
      const when = new Date(`${value}T12:00:00Z`);
      if (Number.isNaN(when.getTime())) {
        failures.push(`${page.route}: ${field} "${value}" is not a real date`);
        continue;
      }
      if (field === 'effectiveDate' && when.getTime() > now.getTime() + 86_400_000) {
        failures.push(
          `${page.route}: effectiveDate ${value} is in the future. A page that has not `
          + 'taken effect is a page that should not be published.',
        );
      }
      if (field === 'lastReviewed') {
        const ageDays = (now.getTime() - when.getTime()) / 86_400_000;
        if (ageDays > REVIEW_INTERVAL_DAYS) {
          warnings.push(
            `${page.route}: last reviewed ${Math.round(ageDays)} days ago. Read it `
            + 'against the system as it now stands and update lastReviewed, or change '
            + 'what it says.',
          );
        }
      }
    }
  }
  return { failures, warnings };
}
