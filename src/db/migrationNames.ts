/**
 * The migration filenames, as data rather than as a directory listing.
 *
 * `migrationFiles()` reads `migrations/` with `readdir`, which is right for the migrator
 * — it needs the SQL itself and always runs from a checkout. It is wrong for anything
 * that ships to a serverless runtime: a bundler traces imports, not `readdir`, so the
 * directory is simply absent from the deployed function and the call returns nothing.
 *
 * REG's /api/health is the consumer that got bitten. It compares the `_migrations` table
 * against the files this build expects, and in a deployed build it could read the table
 * and not the files — so it reported schema "unknown", "connected, but this build cannot
 * read its own migration list", and ok: false against a database with every migration
 * applied. That is the one thing that route exists to get right. Two rounds of
 * `outputFileTracingIncludes` globs failed to fix it, which is the point at which a list
 * the bundler cannot miss beats a cleverer glob.
 *
 * A hand-maintained copy of a directory drifts, so it is not hand-maintained in effect:
 * `tests/migrationList.test.ts` compares this array with the directory and fails on any
 * difference, order included. Adding a migration means adding a line here, and the test
 * says so by name.
 */
export const MIGRATION_NAMES: readonly string[] = [
  '0001_init.sql',
  '0002_front_door.sql',
  '0003_rls.sql',
  '0004_nurses_registry.sql',
  '0005_intake_support.sql',
  '0006_client_portal_reads.sql',
  '0007_engaged_provider_visibility.sql',
  '0008_credential_submissions.sql',
  '0009_provider_bio.sql',
  '0010_case_area_for_provider.sql',
  '0011_provider_reads_own_notes.sql',
  '0012_partner_portal.sql',
  '0013_close_write_to_read_escalation.sql',
  '0014_constrain_the_remaining_writes.sql',
  '0015_documents.sql',
  '0016_sharing_is_not_evidence.sql',
  '0017_a_submission_points_at_its_own_paper.sql',
  '0018_a_disclosure_can_produce_what_it_delivered.sql',
  '0019_one_live_bench_one_open_request.sql',
  '0020_a_partner_can_read_their_own_card.sql',
  '0021_the_audit_log_speaks_one_language.sql',
  '0022_a_missed_shift_is_a_households_missed_shift.sql',
  '0023_a_referral_without_a_log_sheet_is_not_a_referral.sql',
  '0024_a_foreign_key_nobody_indexed.sql',
  '0025_an_advertisement_runs_over_a_period.sql',
  '0026_a_published_rate_is_a_claim.sql',
  '0027_arm_the_nurse_disclosure.sql',
  '0028_a_disclosure_belongs_to_its_own_case.sql',
  '0029_chapter_7_follows_the_nurse.sql',
  '0030_an_ineligible_provider_cannot_reach_a_bench.sql',
  '0031_truncate_is_a_deletion.sql',
  '0032_the_front_door_is_not_the_owner.sql',
  '0033_a_note_knows_who_wrote_it.sql',
  '0034_the_door_code_travels_with_live_work.sql',
  '0035_the_embargo_is_seven_days_of_notice.sql',
  '0036_the_gate_claimed_to_fail_closed.sql',
  '0037_which_rows_block_a_validate.sql',
  '0038_a_disclosure_records_which_wording_each_text_was.sql',
  '0039_a_stated_rate_is_a_number_somebody_said.sql',
  '0040_a_console_role_that_does_not_bypass.sql',
  '0041_a_session_records_which_application_minted_it.sql',
  '0042_the_console_cannot_see_a_portal_session.sql',
  '0043_one_sender_per_family.sql',
  '0044_the_physician_under_a_live_nursing_case.sql',
  '0045_the_console_role_gets_a_connection_of_its_own.sql',
  '0046_a_restored_case_is_a_transition_too.sql',
  '0047_the_complaint_contacts_are_the_timed_one.sql',
  '0048_counting_a_queue_must_not_cost_a_scan_a_screen.sql',
  '0049_a_recreated_view_keeps_nobodys_grants.sql',
  '0050_the_clock_a_response_time_claim_needs.sql',
  '0051_a_public_review_names_no_nurse.sql',
  '0052_the_matcher_cannot_see_who_agreed_to_be_advertised.sql',
  '0053_the_next_introduction_is_the_commitment.sql',
  '0054_the_console_may_step_down_into_the_matcher.sql',
  '0055_a_testimonial_may_not_describe_the_registry_working.sql',
  '0056_the_evidence_behind_the_advertising_register.sql',
  '0057_the_funnel_measured_without_a_third_party.sql',
  '0058_asking_for_a_review_without_asking_for_a_name.sql',
  '0059_what_a_colleague_may_see_without_seeing_the_family.sql',
  '0060_a_second_person_who_can_read_every_household.sql',
  '0061_a_privilege_is_the_first_control.sql',
  '0062_a_record_that_can_be_restated_is_not_a_record.sql',
  '0063_the_audit_trail_had_no_usable_index.sql',
  '0064_i12_holds_after_the_bench_is_published.sql',
  '0065_indexes_the_comments_already_assumed.sql',
  '0066_the_reason_is_the_operators_to_read.sql',
  '0067_the_public_platform_can_drop_its_privileges.sql',
];
