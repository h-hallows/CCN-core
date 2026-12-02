/** Spec § 3.6 and § 3.7 — the compliance record. Append-only at the database level. */
import {
  boolean, check, date, index, integer, jsonb, pgTable, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { referralOutcome, timelineType, userRole } from './enums';
import { cases, households } from './households';
import { providers } from './providers';

export const timelineEntries = pgTable('timeline_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').references(() => cases.id),
  householdId: uuid('household_id').references(() => households.id),
  /** Server-set, never client-supplied. */
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  type: timelineType('type').notNull(),
  author: text('author').notNull(),
  body: text('body').notNull(),
  providerId: uuid('provider_id').references(() => providers.id),
  /**
   * Migration 0033. WHO WROTE THIS, which is not `providerId` — that is who the entry
   * is ABOUT, and a policy read one as the other, so a provider could read the
   * registry's disclosure notes about the household they were referred to. Set
   * server-side from the session claim by `set_timeline_authorship`, never accepted
   * from the caller.
   */
  authoredByRole: userRole('authored_by_role'),
  authoredById: uuid('authored_by_id'),
}, (t) => [
  index('timeline_case_idx').on(t.caseId, t.at),
  index('timeline_household_idx').on(t.householdId, t.at),
]);

export const disclosures = pgTable('disclosures', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').notNull().references(() => cases.id),
  timelineId: uuid('timeline_id').notNull().references(() => timelineEntries.id),
  disclosedTo: text('disclosed_to').notNull(),
  disclosedBy: text('disclosed_by').notNull(),
  /** Counsel question 1 open: a live human channel is the only permitted method. */
  method: text('method').notNull(),
  disclosedAt: timestamp('disclosed_at', { withTimezone: true }).notNull().defaultNow(),
  writtenDueOn: date('written_due_on').notNull(),
  writtenSentOn: date('written_sent_on'),
  writtenMethod: text('written_method'),
  /**
   * § 1812.533(b)(4). Required for RN and LVN referrals, and the timing differs from
   * the written statement above: this must reach the patient BEFORE care begins, not
   * within three business days after the referral. A case cannot go active until
   * nurseDisclosureSentOn is set.
   */
  /**
   * Migration 0027. The provider the household was told about, set at insert and
   * immutable thereafter. The disclosure precedes the referral (I3), so the referral
   * cannot be the place this is recorded — and `nurseDisclosureRequired` is derived
   * from this provider's type by a trigger, never supplied by the caller.
   */
  forProviderId: uuid('for_provider_id').references(() => providers.id),
  /**
   * Derived by `derive_nurse_disclosure_required` (migration 0027) from the referred
   * provider's type. Not settable: a value the caller passes is overwritten, and the
   * column is outside `disclosure_guard`'s allow-list so it cannot be changed after.
   */
  nurseDisclosureRequired: boolean('nurse_disclosure_required').notNull().default(false),
  nurseDisclosureSentOn: date('nurse_disclosure_sent_on'),
  nurseDisclosureMethod: text('nurse_disclosure_method'),
  complaintContactsSentOn: date('complaint_contacts_sent_on'),
  /** Which version of the statutory text was delivered. See content/statutory. */
  statutoryVersion: text('statutory_version').notNull().default('v1'),
  /**
   * Migration 0038. Document key to the version of that text in force when this
   * disclosure was given — because `statutoryVersion` is one value and the portal
   * renders four documents from each row, so three of four labels were wrong whenever
   * the texts diverged. Written at insert and immutable.
   */
  statutoryVersions: jsonb('statutory_versions').notNull().default({}),
  /**
   * Migration 0018. The copy of the § 1812.5095(f) statement that was sent, if one was
   * kept — so the record can produce what it delivered rather than only assert it.
   * Optional: some statements go out by post and nobody scans the copy, and refusing
   * the delivery record without one would make the choice an unrecorded delivery or a
   * fabricated document.
   */
  writtenStatementDocumentId: uuid('written_statement_document_id'),
}, (t) => [
  index('disclosures_case_idx').on(t.caseId, t.disclosedAt),
  index('disclosures_for_provider_idx').on(t.forProviderId),
  check('disclosures_method_live', sql`${t.method} IN ('phone','in_person')`),
]);

export const referrals = pgTable('referrals', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').notNull().references(() => cases.id),
  providerId: uuid('provider_id').notNull().references(() => providers.id),
  /** I3: no referral without a disclosure, enforced by the FK. */
  disclosureId: uuid('disclosure_id').notNull().references(() => disclosures.id),
  referredAt: timestamp('referred_at', { withTimezone: true }).notNull().defaultNow(),
  referredBy: text('referred_by').notNull(),
  outcome: referralOutcome('outcome'),
  outcomeNote: text('outcome_note'),
  outcomeAt: timestamp('outcome_at', { withTimezone: true }),
}, (t) => [
  index('referrals_case_idx').on(t.caseId, t.referredAt),
  index('referrals_provider_idx').on(t.providerId, t.referredAt),
]);

export const referralFeedback = pgTable('referral_feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  referralId: uuid('referral_id').notNull().references(() => referrals.id),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  /** Satisfaction with the REFERRAL SERVICE, per (b)(5)(B). */
  referralServiceRating: integer('referral_service_rating'),
  wouldReferAgain: boolean('would_refer_again'),
  notes: text('notes'),
  /**
   * I7 / § 687.2(e): informs future referral decisions only. It must never drive
   * provider discipline, coaching, training or corrective action.
   */
  useRestriction: text('use_restriction').notNull().default('referral_decisions_only'),
}, (t) => [
  check('referral_feedback_use_restriction', sql`${t.useRestriction} = 'referral_decisions_only'`),
  check('referral_feedback_rating_range', sql`${t.referralServiceRating} BETWEEN 1 AND 5`),
]);
