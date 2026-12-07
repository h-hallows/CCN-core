/**
 * The nurses' registry chapter — Civil Code §§ 1812.524–1812.533.
 *
 * A separate statutory regime from § 1812.5095, which governs CNAs, HCAs and
 * companions. These obligations have no domestic-worker equivalent.
 */
import {
  check, date, index, numeric, pgTable, text, timestamp, unique, uuid, integer, boolean,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { cases, households } from './households';
import { providers } from './providers';
import { referrals } from './compliance';
import { adMedium } from './enums';

void households;

/** § 1812.529 — permanent log sheets. Append-only; a correction supersedes, never edits. */
export const assignmentLog = pgTable('assignment_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').notNull().references(() => cases.id),
  referralId: uuid('referral_id').notNull().references(() => referrals.id),
  providerId: uuid('provider_id').notNull().references(() => providers.id),
  orderReceivedAt: timestamp('order_received_at', { withTimezone: true }).notNull(),
  patientName: text('patient_name').notNull(),
  patientAddress: text('patient_address').notNull(),
  /** § 1812.524 predicate, logged per assignment rather than inferred from the household. */
  attendingPhysician: text('attending_physician').notNull(),
  serviceFrom: timestamp('service_from', { withTimezone: true }).notNull(),
  serviceTo: timestamp('service_to', { withTimezone: true }),
  feeBasis: text('fee_basis').notNull(),
  recordedBy: text('recorded_by').notNull(),
  correctsId: uuid('corrects_id'),
  correctionNote: text('correction_note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('assignment_log_case').on(t.caseId, t.serviceFrom)]);

/**
 * § 1812.527 — the fee schedule, given to a nurse before the interview. A change takes
 * effect only after seven days of conspicuous posting, enforced by a check constraint
 * rather than by a calendar reminder.
 */
export const feeSchedules = pgTable('fee_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  version: integer('version').notNull().unique(),
  /** Fixed maximum, covering all charges. */
  maxFeePct: numeric('max_fee_pct', { precision: 5, scale: 2 }).notNull(),
  paymentTerms: text('payment_terms').notNull(),
  body: text('body').notNull(),
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull(),
  effectiveFrom: date('effective_from').notNull(),
}, (t) => [
  check('fee_schedule_seven_day_embargo', sql`
    ${t.effectiveFrom} >= (${t.postedAt} AT TIME ZONE 'America/Los_Angeles')::date + 7`),
]);

export const feeScheduleDeliveries = pgTable('fee_schedule_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  providerId: uuid('provider_id').notNull().references(() => providers.id),
  scheduleId: uuid('schedule_id').notNull().references(() => feeSchedules.id),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }).notNull(),
  deliveredBy: text('delivered_by').notNull(),
  /** Must be true for RN and LVN. The statute says before the interview, not at signing. */
  beforeInterview: boolean('before_interview').notNull(),
}, (t) => [unique().on(t.providerId, t.scheduleId)]);

/**
 * § 1812.533(c) — a record of all advertisements, correlated to show the date and the
 * publication, reaching back one year.
 *
 * An INTERVAL rather than a date, because the only publication this registry has is a
 * website and a website does not appear on a date: it runs until something replaces it.
 * `appearedTo` null means still appearing. See src/domain/advertising.ts and migration
 * 0025 for why that distinction is the whole of what the section asks for.
 *
 * `carriedName` and `carriedContact` are § 1812.533(b)(2) — the correct name and either
 * the street address or the correct telephone number — recorded as what the
 * advertisement actually carried. A database check refuses a placeholder in either.
 */
export const advertisingLog = pgTable('advertising_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  medium: adMedium('medium').notNull(),
  publication: text('publication').notNull(),
  appearedFrom: date('appeared_from').notNull(),
  appearedTo: date('appeared_to'),
  reference: text('reference'),
  snapshotUrl: text('snapshot_url'),
  carriedName: text('carried_name').notNull(),
  carriedContact: text('carried_contact').notNull(),
  contentHash: text('content_hash'),
  recordedBy: text('recorded_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  correctsId: uuid('corrects_id'),
  correctionNote: text('correction_note'),
}, (t) => [
  index('advertising_log_appeared_from').on(t.appearedFrom),
  index('advertising_log_corrects_idx').on(t.correctsId),
]);

/**
 * Operator-maintained rate ranges for the marketing pages. Never written into page
 * content: a published rate that has drifted is a misleading advertisement under
 * § 1812.533(b)(1), not just a conversion problem.
 */
export const rateRanges = pgTable('rate_ranges', {
  id: uuid('id').primaryKey().defaultRandom(),
  serviceKey: text('service_key').notNull(),
  credentialLevel: text('credential_level').notNull(),
  low: numeric('low', { precision: 6, scale: 2 }).notNull(),
  high: numeric('high', { precision: 6, scale: 2 }).notNull(),
  effectiveFrom: date('effective_from').notNull(),
  note: text('note'),
  /**
   * Migration 0026. A band is an advertising claim under § 1812.533(b)(1), so the
   * record says who made it and when — `effective_from` alone cannot tell a band
   * posted in March for April from one written last night and dated March.
   */
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
  postedBy: text('posted_by').notNull(),
}, (t) => [
  unique().on(t.serviceKey, t.credentialLevel, t.effectiveFrom),
  check('rate_range_ordered', sql`${t.high} >= ${t.low}`),
  index('rate_ranges_in_force').on(t.serviceKey, t.credentialLevel, t.effectiveFrom),
]);

/**
 * The evidence behind the § 1812.533(c) register — migration 0056.
 *
 * `advertisingLog` above is the REGISTER: what was advertised, where, and between which
 * dates. This is what each advertised page actually said on each capture, with a hash so
 * an unchanged page is provably unchanged, and with the registered claims it carried —
 * because in a dispute the question is not only what the page said but what the business
 * held to make it true on that date.
 *
 * Append-only, and a row younger than thirteen months cannot be deleted: § 1812.533(c)
 * requires a year, and thirteen months means a January query can still answer for the
 * previous January. The floor is a trigger rather than a rule in the pruning script,
 * because the script is the thing most likely to be rewritten by somebody who has not
 * read the statute.
 */
export const advertisingSnapshots = pgTable('advertising_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  /** `platform` is this application; `wordpress` is the live site the duty attaches to. */
  source: text('source').notNull(),
  url: text('url').notNull(),
  contentSha: text('content_sha').notNull(),
  text: text('text').notNull(),
  /** Empty for the WordPress property, which predates the register. */
  claimIds: text('claim_ids').array().notNull().default(sql`'{}'`),
  releaseSha: text('release_sha'),
  recordedBy: text('recorded_by').notNull().default('advertising-snapshot'),
}, (t) => [
  index('advertising_snapshots_url_idx').on(t.source, t.url, t.capturedAt),
  index('advertising_snapshots_captured_idx').on(t.capturedAt),
  check('advertising_snapshots_source', sql`${t.source} IN ('platform', 'wordpress')`),
  check('advertising_snapshots_sha', sql`${t.contentSha} ~ '^[0-9a-f]{64}$'`),
]);
