/**
 * T50 — the gate on a legal page's dates.
 *
 * Terms of service and a privacy notice are the two documents a court reads to
 * characterise a relationship. Marketing copy can be argued as puffery; terms cannot.
 * A terms page with no effective date cannot be shown to have applied on the day
 * something happened, which is the only question it will ever be asked.
 */
import { describe, expect, it } from 'vitest';
import { checkLegalFreshness, REVIEW_INTERVAL_DAYS } from '../src/legalPages';

const NOW = new Date('2026-12-07T12:00:00Z');
const good = {
  route: '/terms', effectiveDate: '2026-12-01', lastReviewed: '2026-12-01',
};

describe('what fails the build', () => {
  it('a missing date', () => {
    const { failures } = checkLegalFreshness([{ ...good, effectiveDate: '' }], NOW);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/effectiveDate is "", which is not a date/);
    expect(failures[0], 'the message does not say why it matters')
      .toMatch(/applied on any particular day/);
  });

  it('a date that is not one', () => {
    expect(checkLegalFreshness([{ ...good, lastReviewed: 'last spring' }], NOW).failures)
      .toHaveLength(1);
    expect(checkLegalFreshness([{ ...good, effectiveDate: '2026-13-45' }], NOW).failures)
      .toHaveLength(1);
  });

  it('an effective date in the future', () => {
    // A page that has not taken effect is a page that should not be published.
    const { failures } = checkLegalFreshness(
      [{ ...good, effectiveDate: '2027-06-01' }], NOW);
    expect(failures[0]).toMatch(/has not taken effect/);
  });

  it('no legal pages at all', () => {
    /*
     * The case the live site is in: it has a terms page with no terms on it. An empty
     * list reads as "this does not apply to us", and for an application that takes a
     * household's health details it never does.
     */
    const { failures } = checkLegalFreshness([], NOW);
    expect(failures[0]).toMatch(/no legal pages are declared at all/);
  });
});

describe('what warns instead', () => {
  it('a review older than a year', () => {
    /*
     * A warning rather than a failure, because a year-old review of a notice nothing has
     * changed is a diligence matter, and a build that refused it would stop a deployment
     * for a reason the deployer cannot fix in the moment.
     */
    const stale = { ...good, lastReviewed: '2025-01-01' };
    const { failures, warnings } = checkLegalFreshness([stale], NOW);
    expect(failures).toEqual([]);
    expect(warnings[0]).toMatch(/last reviewed \d+ days ago/);
    expect(warnings[0]).toMatch(/or change what it says/);
  });

  it('nothing at all when the dates are current', () => {
    const { failures, warnings } = checkLegalFreshness([good], NOW);
    expect(failures).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('is a year, to the day, and that number is in one place', () => {
    const edge = {
      ...good,
      lastReviewed: new Date(NOW.getTime() - REVIEW_INTERVAL_DAYS * 86_400_000)
        .toISOString().slice(0, 10),
    };
    expect(checkLegalFreshness([edge], NOW).warnings).toEqual([]);
  });
});
