/**
 * The funnel's shape, and the two places it could lie.
 *
 * The parity test is the one that matters: the list in TypeScript and the enum in
 * Postgres are two copies of the same decision, and the failure when they drift is
 * silent — a renamed event name writes nothing and the console's conversion rate reads
 * zero, which looks like a traffic problem rather than a bug.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ABANDON_FIELDS, COST_PAGE_NOTE, MIN_FUNNEL_SAMPLE, PHONE_NOTE, SITE_EVENT_NAMES,
  abandonmentByField, conversion, isEventPath, isVisitId, readSiteEvent,
} from '../src/domain/events';
import type { FunnelCounts } from '../src/domain/events';

const MIGRATION = 'migrations/0057_the_funnel_measured_without_a_third_party.sql';

function counts(over: Partial<FunnelCounts> = {}): FunnelCounts {
  return {
    started: 0, abandoned: 0, submitted: 0, phoneRevealed: 0, phoneTapped: 0,
    costBandViewed: 0, disclosureViewed: 0, rereferralCopyViewed: 0, ...over,
  };
}

describe('the event names are one decision in two places', () => {
  it('matches the database enum exactly, in order', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const block = sql.slice(
      sql.indexOf('CREATE TYPE site_event_name'),
      sql.indexOf(');', sql.indexOf('CREATE TYPE site_event_name')),
    );
    const inSql = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inSql).toEqual([...SITE_EVENT_NAMES]);
  });

  it('is the eight the work order names and no more', () => {
    expect(SITE_EVENT_NAMES).toHaveLength(8);
  });
});

describe('what the write route will accept', () => {
  const visit = 'a1b2c3d4e5f60718';

  it('takes a plain event', () => {
    expect(readSiteEvent({ name: 'phone_tapped', path: '/enquire', visit }))
      .toEqual({ name: 'phone_tapped', path: '/enquire', visit, field: null });
  });

  it('refuses an event name it does not know', () => {
    expect(readSiteEvent({ name: 'page_view', path: '/', visit }))
      .toEqual({ reason: 'unknown event name' });
  });

  /*
   * The query string is the whole privacy question in one assertion. A referrer or a
   * `?utm_term=` carries the search somebody typed, and on this subject the search is
   * the sensitive part.
   */
  it('refuses a path carrying a query string rather than stripping it', () => {
    expect(readSiteEvent({ name: 'phone_tapped', path: '/enquire?utm_term=hospice+nurse+for+mom', visit }))
      .toEqual({ reason: 'path is not a bare route' });
  });

  it('refuses a fragment, a bare word, and whitespace', () => {
    for (const path of ['/enquire#form', 'enquire', '/en quire', '/x\n']) {
      expect(readSiteEvent({ name: 'phone_tapped', path, visit })).toHaveProperty('reason');
    }
  });

  it('refuses a visit id that is not an opaque hex value', () => {
    for (const bad of ['', 'short', 'jane@example.com', 'a'.repeat(65), 'A1B2C3D4']) {
      expect(readSiteEvent({ name: 'phone_tapped', path: '/', visit: bad }))
        .toEqual({ reason: 'visit is not an opaque hex id' });
    }
  });

  it('lets only an abandonment name a field', () => {
    expect(readSiteEvent({ name: 'inquiry_submitted', path: '/enquire', visit, field: 'phone' }))
      .toEqual({ reason: 'only an abandonment names a field' });
    expect(readSiteEvent({ name: 'inquiry_abandoned', path: '/enquire', visit, field: 'phone' }))
      .toMatchObject({ field: 'phone' });
  });

  /*
   * The field is the one place a caller could put text of their own, so the list is
   * closed. An unrecognised field reports as an abandonment with no field rather than
   * storing the string.
   */
  it('refuses a field that is not on the enquiry form', () => {
    expect(readSiteEvent({ name: 'inquiry_abandoned', path: '/enquire', visit, field: 'ssn' }))
      .toEqual({ reason: 'not a field of the enquiry form' });
    expect(readSiteEvent({
      name: 'inquiry_abandoned', path: '/enquire', visit,
      field: 'Mum is discharging Monday after a hip replacement',
    })).toEqual({ reason: 'not a field of the enquiry form' });
  });

  it('refuses something that is not an object at all', () => {
    for (const body of [null, 'x', 42, undefined]) {
      expect(readSiteEvent(body)).toEqual({ reason: 'not an object' });
    }
  });

  it('accepts an abandonment with no field, because not knowing is an answer', () => {
    expect(readSiteEvent({ name: 'inquiry_abandoned', path: '/enquire', visit }))
      .toMatchObject({ field: null });
  });
});

describe('the funnel refuses to divide small numbers', () => {
  it('reports counts and the shortfall below the floor', () => {
    expect(conversion(counts({ started: 24, submitted: 1 })))
      .toEqual({ known: false, of: 24, need: MIN_FUNNEL_SAMPLE });
  });

  /*
   * The specific lie this prevents: one submission in twenty-four starts is "4%", a
   * figure somebody would act on, computed from a single event.
   */
  it('does not print a percentage from one submission', () => {
    const result = conversion(counts({ started: 24, submitted: 1 }));
    expect(result).not.toHaveProperty('percent');
  });

  it('divides once there is a sample', () => {
    expect(conversion(counts({ started: 200, submitted: 17 })))
      .toEqual({ known: true, percent: 8.5, of: 200 });
  });

  it('uses starts as the denominator, not starts plus submissions', () => {
    expect(conversion(counts({ started: 100, submitted: 25 })))
      .toMatchObject({ percent: 25 });
  });
});

describe('where people stop', () => {
  it('orders by count, worst first', () => {
    expect(abandonmentByField([
      { field: 'phone', count: 3 },
      { field: 'message', count: 9 },
      { field: 'careType', count: 9 },
    ])).toEqual([
      { field: 'careType', count: 9 },
      { field: 'message', count: 9 },
      { field: 'phone', count: 3 },
    ]);
  });

  it('folds anything it does not recognise into unknown rather than dropping it', () => {
    expect(abandonmentByField([
      { field: null, count: 2 },
      { field: 'retiredFieldName', count: 1 },
    ])).toEqual([{ field: 'unknown', count: 3 }]);
  });

  it('covers every field on the enquiry form', () => {
    expect(ABANDON_FIELDS).toContain('message');
    expect(ABANDON_FIELDS).toContain('phone');
    expect(new Set(ABANDON_FIELDS).size).toBe(ABANDON_FIELDS.length);
  });
});

describe('the interpretation notes ship with the figures', () => {
  /*
   * I5: the rate is the provider's and is negotiated with the household. The wrong
   * reading of a cost-page figure is "our prices are scaring people off", and acting on
   * that means putting prices on the site, which this registry cannot do.
   */
  it('says a cost-page view is reach rather than loss', () => {
    expect(COST_PAGE_NOTE).toMatch(/not evidence of a price/i);
    expect(COST_PAGE_NOTE).toMatch(/reach, not as loss/i);
  });

  it('says a revealed number that is not tapped is not a lost caller', () => {
    expect(PHONE_NOTE).toMatch(/not a lost caller/i);
  });
});

describe('what is not in the table', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it('declares no column for an address, an agent or a referrer', () => {
    const columns = sql.slice(
      sql.indexOf('CREATE TABLE IF NOT EXISTS site_events'),
      sql.indexOf('CREATE INDEX'),
    );
    for (const forbidden of ['ip', 'addr', 'agent', 'referr', 'referer', 'inquiry_id']) {
      expect(columns.toLowerCase()).not.toMatch(new RegExp(`^\\s+\\w*${forbidden}`, 'im'));
    }
  });

  it('refuses the public role any read of it', () => {
    expect(sql).toMatch(/REVOKE SELECT[^;]*FROM ccn_app/);
    expect(sql).toMatch(/GRANT INSERT ON TABLE site_events TO ccn_app/);
  });
});
