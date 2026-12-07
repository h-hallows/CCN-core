/**
 * Every enum in the schema. Spec § 3.1, plus the two the front door added in § 3.4
 * and § 3.1 of the architecture spec.
 */
import { pgEnum } from 'drizzle-orm/pg-core';

export const providerType = pgEnum('provider_type', ['RN', 'LVN', 'CNA', 'HCA', 'companion']);

export const providerStatus = pgEnum('provider_status', ['active', 'inactive', 'do_not_refer']);

export const credentialType = pgEnum('credential_type', [
  'rn_license', 'lvn_license', 'cna_cert', 'hca_registry', 'live_scan',
  'tb_clearance', 'cpr_bls', 'auto_insurance', 'drivers_license', 'immunization', 'other',
]);

export const careType = pgEnum('care_type', [
  'companion', 'personal_care', 'skilled_nursing', 'post_surgical',
  'overnight_newborn', 'respite', 'hospice_support',
]);

export const caseStatus = pgEnum('case_status', [
  'inquiry', 'matching', 'referred', 'active', 'paused', 'ended',
]);

export const urgency = pgEnum('urgency', ['discharge', 'same_day', 'next_day', 'routine']);

export const paymentMethod = pgEnum('payment_method', ['private', 'ltc_policy', 'va', 'other']);

export const timelineType = pgEnum('timeline_type', [
  'inquiry', 'call', 'note', 'shortlist', 'referral', 'disclosure',
  'written_disclosure', 'schedule_change', 'document', 'status_change',
]);

/** I4: no `registry` member. The registry cannot end a relationship. */
export const endedBy = pgEnum('ended_by', ['household', 'provider', 'mutual']);

export const shiftBlock = pgEnum('shift_block', ['AM', 'PM', 'NOC']);

export const endReason = pgEnum('end_reason', [
  'moved_to_direct_arrangement', 'care_no_longer_needed', 'hospitalized',
  'moved_to_facility', 'deceased', 'cost', 'household_dissatisfied',
  'provider_unavailable', 'moved_to_another_agency', 'other',
]);

export const referralOutcome = pgEnum('referral_outcome', [
  'engaged', 'declined_by_household', 'declined_by_provider', 'no_response',
]);

export const metricEvent = pgEnum('metric_event', [
  'inquiry_received', 'first_contact', 'shortlist_generated', 'referral_made',
  'engagement_started', 'engagement_ended', 'operator_session', 'credential_renewed',
  'service_failure', 'billed_hours_recorded',
]);

export const serviceFailureKind = pgEnum('service_failure_kind', [
  'missed_shift', 'unanswered_discharge_call', 'lapsed_credential_reached_household',
  'no_eligible_provider_available', 'other',
]);

/** Architecture spec § 3.4. Four audiences, one users table. */
export const userRole = pgEnum('user_role', ['operator', 'household', 'provider', 'partner']);

/** Architecture spec § 3.1. The status of a household's request against a bench. */
export const shortlistRequestStatus = pgEnum('shortlist_request_status', [
  'pending', 'referred', 'declined_by_household', 'withdrawn',
]);

/**
 * Web build spec § 4.2, W8. What a provider hands in, before anyone has checked it.
 * A submission is not a credential and nothing computes eligibility from one.
 */
export const credentialSubmissionState = pgEnum('credential_submission_state', [
  'submitted', 'accepted', 'rejected',
]);

/**
 * Migration 0015. What a document is, so a file list can be read without opening
 * anything — and so the § 1812.5095 paperwork can be found by what it is rather than by
 * what somebody happened to call the file.
 */
export const documentKind = pgEnum('document_kind', [
  'credential', 'registry_agreement', 'written_notice', 'written_statement',
  'nurse_disclosure', 'correspondence', 'other',
]);

/** One value today. Here so an external backend can be added without a rewrite. */
export const documentStorage = pgEnum('document_storage', ['postgres']);

/**
 * Migration 0025. Where an advertisement appeared, § 1812.533(c).
 *
 * The split that matters is not what kind of thing it is but whether appearing is an act
 * or a state. The first six run until withdrawn, so their entries carry an open
 * interval; the last three happened on a day and their entries close on it. See
 * src/domain/advertising.ts, which holds the same list with the reasoning attached.
 */
export const adMedium = pgEnum('ad_medium', [
  'website', 'directory', 'paid_search', 'paid_social', 'social_profile', 'signage',
  'print', 'broadcast', 'mail',
]);

/**
 * Migration 0041. Which application minted a session.
 *
 * `users` and `sessions` are shared by all four audiences and both applications, and a
 * session row used to say nothing about who issued it — the boundary was one SQL
 * predicate in the console and one line of TypeScript in the public platform. Two
 * values, not four: the operator is the console and every other role is the portal, so
 * a fifth role added later gets the portal, which is the safe direction.
 */
export const sessionAudience = pgEnum('session_audience', ['console', 'portal']);

/**
 * How an enquiry arrived, and where it ended. Migration 0050.
 *
 * Enums rather than text because a channel nobody meant is then a constraint violation
 * at the moment it is written rather than a bucket in a report nobody can explain. Only
 * `engaged` is derived; the other four outcomes are an operator's judgement about a
 * family who stopped replying or wanted something this registry does not do, and no row
 * in this database records that.
 */
export const inquiryChannel = pgEnum('inquiry_channel', [
  'web_form', 'phone', 'referral_partner', 'email',
]);

export const inquiryOutcome = pgEnum('inquiry_outcome', [
  'engaged', 'declined', 'no_fit', 'lapsed', 'out_of_scope',
]);
