-- 0062 — a gate fires when the row becomes effective, not only when its text is written.
--
-- Four controls, each correct about one thing and silent about the moment that matters.
--
--  * The two testimonial gates are `BEFORE INSERT OR UPDATE OF body, attribution`, so
--    the flip from `published = false` to `true` — the only transition that makes the
--    row public — runs neither of them.
--  * `assert_review_request_is_ripe()` is careful about WHEN and WHO and never asks
--    whether the household is still on the registry.
--  * `consents` has no unique index, so a withdrawal withdraws one of the duplicate rows
--    and `household_shares_outcome_with_partner()` keeps returning true.
--  * `fee_schedule_deliveries` is the § 1812.527 evidence and has no guard at all.
--
-- The pattern is the same each time: the rule was written against the statement somebody
-- imagined, rather than against every statement that reaches the fact.

-- ---------------------------------------------------------------------------
-- 1. A review names no provider, checked when it becomes public.
-- ---------------------------------------------------------------------------
--
-- I13's predicate is not static: `assert_review_names_no_provider()` reads `providers`
-- live, so its answer changes after the row is written. Combined with the column list,
-- this is a legal sequence of statements that publishes a review naming a referred
-- nurse:
--
--   1. Paste "Rosalind was wonderful with my mother" while no active provider's first
--      name is within one edit of `rosalind` — she has not been onboarded yet, or her
--      row is soft-deleted. The INSERT passes. The row sits unpublished.
--   2. Onboard or restore Rosalind. `providers.deleted_at = NULL` is a plain UPDATE.
--   3. `UPDATE testimonials SET published = true`. Neither gate fires, because
--      `published` is not in either column list.
--
-- Which is the live WordPress defect I18 was written from ("Caregiver Anthony"), reached
-- without breaking a single rule. The consent gate DOES fire on that UPDATE, which is
-- why the omission is easy to miss: publishing was guarded for one rule and not the
-- other two.
--
-- SO THE COLUMN LISTS GO. A gate on a row's content fires on every transition that makes
-- the row effective, and the cost of re-running these two on an unrelated UPDATE is one
-- regex pass and one roster read.
DROP TRIGGER IF EXISTS trg_review_names_no_provider ON testimonials;
CREATE TRIGGER trg_review_names_no_provider
  BEFORE INSERT OR UPDATE ON testimonials
  FOR EACH ROW EXECUTE FUNCTION assert_review_names_no_provider();

DROP TRIGGER IF EXISTS trg_testimonial_describes_a_referral ON testimonials;
CREATE TRIGGER trg_testimonial_describes_a_referral
  BEFORE INSERT OR UPDATE ON testimonials
  FOR EACH ROW EXECUTE FUNCTION assert_testimonial_describes_a_referral();

-- And the other direction, because step 2 above is the statement nothing watches. A
-- provider arriving or coming back must not quietly make a published review name
-- somebody. REFUSE rather than unpublish: which review to withdraw, or whether the name
-- is a coincidence, is a judgement for the operator and not for a trigger.
CREATE OR REPLACE FUNCTION assert_no_published_review_names_this_provider()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE offending text;
BEGIN
  -- Only a transition that makes the provider visible to the rule matters: a new row, a
  -- restore, or a name change. An unrelated UPDATE on a provider should cost nothing.
  IF TG_OP = 'UPDATE'
     AND NEW.full_name = OLD.full_name
     AND (NEW.deleted_at IS NOT NULL) = (OLD.deleted_at IS NOT NULL)
     AND NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  /*
   * The same comparison 0051's gate makes, in the other direction: one provider's first
   * name against every word of every PUBLISHED testimonial. Four characters and
   * `within_one_edit`, identical to 0051 — a different threshold here would mean a body
   * refused on insert and permitted on arrival, or the reverse, which is worse than
   * either rule on its own.
   */
  SELECT t.id::text INTO offending
    FROM testimonials t
    CROSS JOIN LATERAL (
      SELECT lower(split_part(NEW.full_name, ' ', 1)) AS first_name
    ) n
    CROSS JOIN LATERAL regexp_split_to_table(
      lower(coalesce(t.body, '') || ' ' || coalesce(t.attribution, '')),
      '[^a-z]+'
    ) AS word
   WHERE t.published
     AND length(n.first_name) >= 4
     AND length(word) >= 4
     AND within_one_edit(word, n.first_name)
   LIMIT 1;

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'Published testimonial % reads as naming this person. A published review that '
      'names a referred nurse says the registry employs and supervises her, which is '
      '§ 1812.5095(b)(1) and (b)(6). Withdraw or reword the review first — which one, '
      'and whether the name is a coincidence, is not a decision a trigger should make.',
      offending;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_provider_arrival_names_no_review ON providers;
CREATE TRIGGER trg_provider_arrival_names_no_review
  BEFORE INSERT OR UPDATE ON providers
  FOR EACH ROW EXECUTE FUNCTION assert_no_published_review_names_this_provider();

-- ---------------------------------------------------------------------------
-- 2. A household that has been removed is not asked for a review.
-- ---------------------------------------------------------------------------
--
-- 0058 checks that a referral happened, that fourteen days have passed, and that nobody
-- was asked in the last 180 days. It reads `cases` by id and never looks at `deleted_at`
-- on either `cases` or `households`.
--
-- So: a family's son rings and asks to be taken off the registry. The operator soft-
-- deletes the household. The case keeps `status = 'ended'`, its referral is still there,
-- and no review was ever requested — which is exactly the shape the screen reads as
-- ready-to-ask. The operator clicks, the gate permits it, and a marketing solicitation
-- goes to a family who asked to be removed. The `review_requests` row is then
-- append-only and cannot be corrected.
--
-- The trigger is the right place rather than the query: it covers the console, a script
-- and the seed at once, and the read side can then be fixed for the operator's sake
-- rather than for the household's.
CREATE OR REPLACE FUNCTION assert_review_request_is_ripe() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  first_referral timestamptz;
  case_status    text;
  previous       timestamptz;
  removed        boolean;
BEGIN
  /*
   * FIRST, BECAUSE IT IS ABOUT STANDING RATHER THAN TIMING. The row stays, so the record
   * of the referral stays; what ends is the registry's standing to write to them.
   */
  SELECT (c.deleted_at IS NOT NULL OR h.deleted_at IS NOT NULL) INTO removed
    FROM cases c JOIN households h ON h.id = c.household_id
   WHERE c.id = NEW.case_id;

  IF removed THEN
    RAISE EXCEPTION
      'This household or case has been removed from the registry. A review request is '
      'an email to a family, and a family that has been removed is not written to.';
  END IF;

  SELECT min(r.referred_at) INTO first_referral
    FROM referrals r WHERE r.case_id = NEW.case_id;
  SELECT c.status::text INTO case_status FROM cases c WHERE c.id = NEW.case_id;

  IF first_referral IS NULL THEN
    RAISE EXCEPTION
      'This case has had no referral, so there is nothing to review. A household that '
      'enquired and was never matched has not received a service.';
  END IF;

  IF first_referral > now() - interval '14 days' AND case_status <> 'ended' THEN
    RAISE EXCEPTION
      'The first referral on this case was % and the gate is fourteen days. A review '
      'asked for in the first week measures relief that somebody turned up, not whether '
      'the arrangement works. A case that has ended may be asked at any time.',
      first_referral::date;
  END IF;

  SELECT max(rr.requested_at) INTO previous
    FROM review_requests rr WHERE rr.case_id = NEW.case_id;
  IF previous IS NOT NULL AND previous > now() - interval '180 days' THEN
    RAISE EXCEPTION
      'This household was asked on % and silence is an answer. Six months, so that the '
      'arrangement being asked about is not the one they already declined to discuss.',
      previous::date;
  END IF;

  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 3. One live consent per subject and kind, so a withdrawal withdraws it.
-- ---------------------------------------------------------------------------
--
-- `grantConsent` is a read-modify-write: SELECT for a live row, throw if found, else
-- INSERT. Two operators, or one double-submitting the form, both read nothing and both
-- insert. `revokeConsent` then revokes ONE row by id, and
-- `household_shares_outcome_with_partner()` is `EXISTS (… revoked_at IS NULL)` — so it
-- still returns true, the partner portal keeps serving the outcome, and the audit log
-- records a withdrawal that had no effect.
--
-- The same shape applies to `photo`, which gates `providers.photo_url` through
-- `providers_photo_requires_consent`, and to `testimonial`, where
-- `unpublish_on_revoked_consent` only unpublishes rows whose `consent_id = NEW.id`.
--
-- PARTIAL, over live rows only, for the reason `credentials_one_live_per_type` is
-- partial: the history of granted-then-revoked consents has to stay, and a family may
-- re-grant after withdrawing.
--
-- Checked before created, because production holds real rows and a unique index that
-- fails halfway through a migration is worse than a refusal that says what to do. The
-- house pattern is 0025's embargo check.
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM consents WHERE revoked_at IS NULL
     GROUP BY subject_type, subject_id, kind HAVING count(*) > 1) d;
  IF n > 0 THEN
    RAISE EXCEPTION
      'consents holds % duplicated live (subject, kind) groups. Revoke the redundant '
      'rows by hand first: a revocation revokes one row, so a duplicate is a withdrawal '
      'that did nothing, and this index would make that permanent rather than fix it.', n;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS consents_one_live_per_subject_kind
  ON consents (subject_type, subject_id, kind) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- 4. The § 1812.527 evidence is a record, so it is not edited.
-- ---------------------------------------------------------------------------
--
-- 0014 found exactly this problem and fixed the other half of it: "`fee_schedules` had
-- no immutability guard at all, while `fee_schedule_deliveries` is read as proof a nurse
-- received schedule X before their interview." It then armed `fee_schedule_guard` on the
-- SCHEDULE and left the DELIVERY ROW — the evidence itself — with no trigger at all.
--
-- `nurseDeliveries` is the § 1812.527 compliance screen and exists to answer "was every
-- nurse given one, and before the interview". A single `UPDATE
-- fee_schedule_deliveries SET before_interview = true, delivered_at = '2026-01-02'`
-- turns a red row compliant, with no trigger to refuse it and no UPDATE-shaped audit
-- trail, because the only `audit()` call on this table is in the create path.
--
-- A delivery recorded in error is corrected the way the rest of this schema corrects
-- things: a second row, not an edit.
CREATE OR REPLACE FUNCTION assert_delivery_is_a_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'A fee schedule delivery is a record of something handed to a nurse. It is not '
    'edited and not removed — § 1812.527 is answered by which version reached them and '
    'whether it was before the interview, and both facts are this row. Record a second '
    'delivery instead.';
END $$;

DROP TRIGGER IF EXISTS trg_delivery_is_a_record ON fee_schedule_deliveries;
CREATE TRIGGER trg_delivery_is_a_record
  BEFORE UPDATE OR DELETE ON fee_schedule_deliveries
  FOR EACH ROW EXECUTE FUNCTION assert_delivery_is_a_record();

DROP TRIGGER IF EXISTS trg_fee_schedule_deliveries_no_truncate ON fee_schedule_deliveries;
CREATE TRIGGER trg_fee_schedule_deliveries_no_truncate
  BEFORE TRUNCATE ON fee_schedule_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION deny_mutation();

-- `service_failures` is the same shape with lower stakes: a missed shift is a fact about
-- a day, and it is the denominator of the § 8 capacity measure ("active cases held
-- concurrently without a service failure"). Editing `on_date` or `kind` moves that
-- figure with no trace.
--
-- ITS OWN MESSAGE, not a reuse of the one above. The first draft of this migration
-- pointed both triggers at `assert_delivery_is_a_record()`, so an operator editing a
-- missed shift was told about fee schedules and § 1812.527. A refusal that names the
-- wrong record is worse than a terse one: it sends the reader to the wrong screen.
CREATE OR REPLACE FUNCTION assert_service_failure_is_a_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'A service failure is a fact about a day — a missed shift, an unanswered discharge '
    'call. It is not edited and not removed, because it is the denominator of the '
    'capacity measure: moving a date moves the figure the whole tool is judged by. '
    'Record the correction as its own row.';
END $$;

DROP TRIGGER IF EXISTS trg_service_failure_is_a_record ON service_failures;
CREATE TRIGGER trg_service_failure_is_a_record
  BEFORE UPDATE OR DELETE ON service_failures
  FOR EACH ROW EXECUTE FUNCTION assert_service_failure_is_a_record();

DROP TRIGGER IF EXISTS trg_service_failures_no_truncate ON service_failures;
CREATE TRIGGER trg_service_failures_no_truncate
  BEFORE TRUNCATE ON service_failures
  FOR EACH STATEMENT EXECUTE FUNCTION deny_mutation();

-- Both tables now refuse every UPDATE, so the privilege goes too — 0061's rule, applied
-- to the tables this migration creates guards for.
REVOKE UPDATE ON TABLE fee_schedule_deliveries FROM ccn_app, ccn_console;
REVOKE UPDATE ON TABLE service_failures FROM ccn_app, ccn_console;
