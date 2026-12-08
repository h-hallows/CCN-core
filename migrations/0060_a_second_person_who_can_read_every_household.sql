-- Granting somebody the console is an act with a name of its own.
--
-- WHY THIS IS NOT THE `user` ENTITY. Both write `users`. `user` is labelled "Portal
-- account" and its audit spans resolve through `household_users` and `provider_users`,
-- because a portal account always belongs to a family or a provider. Console access
-- belongs to neither, and it is the single most consequential grant in this system: the
-- person who receives it can read every household on it. An audit trail that records
-- that as "Portal account created" is a trail nobody reads twice.
--
-- MUST AGREE WITH `AUDIT_ENTITIES` in src/domain/audit.ts; tests/audit.test.ts fails if
-- the vocabulary here and the names there differ.

ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_entity_vocabulary;

ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_entity_vocabulary CHECK (entity IN (
    'advertisement', 'assignment', 'audit_log', 'case', 'compliance', 'consent',
    'credential', 'credential_submission', 'disclosure', 'disclosure_log_export',
    'document', 'fee_schedule', 'fee_schedule_delivery', 'household', 'inquiry',
    'operator_account', 'operator_session', 'provider', 'provider_application',
    'published_shortlist', 'rate_band', 'referral', 'referral_feedback',
    'referral_partner', 'rereferral_request', 'review_request',
    'service_failure', 'shortlist_request', 'timeline_entry', 'today',
    'unattributed_referral', 'user'
  )) NOT VALID;

-- ---------------------------------------------------------------------------
-- The console may record one, which it could not.
--
-- `ccn_console` has UPDATE on `users` for the display-name path and INSERT through the
-- sign-in upsert. Withdrawing access sets `disabled_at`, which is the same privilege —
-- nothing new is granted here. Stated rather than assumed, because the console screen
-- that does it is new and a grant that half-works is worse than one that refuses.
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON users TO ccn_console;
