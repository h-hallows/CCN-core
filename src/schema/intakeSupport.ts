/** Support tables for the public intake surface. Web build spec § 3 and § 7. */
import { bigserial, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { urgency } from './enums';

/** Hashed key: an IP beside "post-surgical, Beverly Hills" is identifying. */
export const rateLimitHits = pgTable('rate_limit_hits', {
  id: bigserial('id', { mode: 'bigint' }).primaryKey(),
  keyHash: text('key_hash').notNull(),
  route: text('route').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('rate_limit_window').on(t.route, t.keyHash, t.at)]);

export const notificationKind = pgEnum('notification_kind', [
  'inquiry', 'provider_application', 'partner_referral', 'shortlist_request',
  'shortlist_published', 'written_statement_due', 'nurse_disclosure_outstanding',
  'credential_expiring', 'portal_invite',
]);

/**
 * The outbox. A notification that exists only as a console.log is one that was never
 * sent; writing the row first means nothing is lost before a mail provider is wired.
 *
 * `subject` and `body` carry nothing identifying — spec § 7. The detail the console
 * needs lives in `payload`, which never reaches an inbox.
 */
export const operatorNotifications = pgTable('operator_notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: notificationKind('kind').notNull(),
  urgency: urgency('urgency'),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  payload: jsonb('payload').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  deliveryMethod: text('delivery_method'),
  readAt: timestamp('read_at', { withTimezone: true }),
});

/**
 * The eight funnel events — work order 04 T70.
 *
 * WHY THESE ARE NOT IN A VENDOR'S DATABASE. The flow that most needs measuring is the
 * intake flow, and the intake flow collects care needs, urgency, who it is for and the
 * payment route. A third-party analytics script on that page sends the page, the
 * referrer and a device identifier to somebody else's server on behalf of a family
 * arranging care for a parent. So the events land here.
 *
 * WHAT THE COLUMNS ARE MISSING, which is most of the design. No IP address — the rate
 * limiter hashes one because it has to count per caller, and a funnel does not. No user
 * agent. No referrer and no query string, because on this subject the search somebody
 * typed is itself sensitive. And no foreign key to `inquiries`: `visit` is a random
 * value the browser invents per visit and forgets, which stitches a started to a
 * submitted and can answer nothing about who that was. Migration 0057 says all of this
 * at length, including why UPDATE is refused and DELETE only past ninety days.
 */
export const siteEventName = pgEnum('site_event_name', [
  'inquiry_started', 'inquiry_abandoned', 'inquiry_submitted',
  'phone_revealed', 'phone_tapped', 'cost_page_band_viewed',
  'disclosure_viewed', 'rereferral_copy_viewed',
]);

export const siteEvents = pgTable('site_events', {
  id: bigserial('id', { mode: 'bigint' }).primaryKey(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  name: siteEventName('name').notNull(),
  /** The route, with no query string: the path is the page, the query is the person. */
  path: text('path').notNull(),
  /** Random per visit, forgotten after it, and joined to nothing. */
  visit: text('visit').notNull(),
  /** Only for `inquiry_abandoned`: the last field reached, from a fixed list. */
  field: text('field'),
}, (t) => [
  index('site_events_at_idx').on(t.at),
  index('site_events_funnel_idx').on(t.name, t.at),
  index('site_events_visit_idx').on(t.visit, t.at),
]);
