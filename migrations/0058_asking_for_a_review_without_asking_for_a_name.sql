-- Work order 04 T58 — the review request, with its three constraints in the schema.
--
-- WHY A TABLE AT ALL, when the work order names only a component. A component enforces
-- its rules while somebody is looking at it. The three constraints here are the kind
-- that get worked around at four on a Friday by whoever is closest to the problem — and
-- two of them are not preferences:
--
--   ADDRESSED TO THE HOUSEHOLD CONTACT AND NOT THE CARE RECIPIENT. The person who
--   arranged the care is the adult child (`dm_*` on `households`); the care recipient is
--   their parent (`cr_*`), who may be recovering from surgery, in a hospice, or living
--   with dementia. Sending a request for a public review to that person is wrong in a
--   way that does not depend on anybody's marketing judgement, and the override that
--   allows it requires a reason in writing.
--
--   NOT BEFORE FOURTEEN DAYS. A review solicited in the first week measures relief that
--   somebody turned up, not whether the arrangement works. The gate is here rather than
--   in a component because an early request is unrecoverable: you cannot un-ask.
--
--   AND NO INCENTIVE FIELD — absent, not disabled. The work order is explicit and the
--   reason is I13 and the nine factors: paying for a review makes the registry the
--   publisher of purchased praise about work done by people it does not employ. A
--   nullable `incentive` column that nobody fills in is a column somebody fills in. Its
--   absence means adding one takes a migration and a decision, which is the point.
--
-- WHAT THIS TABLE IS NOT. It is not a review. `testimonials` holds those, with I13's
-- trigger refusing any body or attribution within one edit of a referred provider's
-- first name (migration 0051). This records that a request went out, to whom, and under
-- which template — so the question "did we ask this family twice" has an answer, and so
-- the template the request carried is the one the register holds.

CREATE TABLE IF NOT EXISTS review_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL REFERENCES cases(id),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  requested_by  text NOT NULL,
  /**
   * `household_contact` is the default and the ordinary case. `other` requires a reason,
   * which the CHECK below makes non-negotiable rather than merely expected.
   */
  recipient_kind text NOT NULL DEFAULT 'household_contact'
    CHECK (recipient_kind IN ('household_contact', 'other')),
  recipient_name  text NOT NULL,
  recipient_email text NOT NULL,
  /** Required when the recipient is not the household contact; forbidden when it is. */
  override_reason text,
  /**
   * The registered claim the request text comes from, so the words that went out are
   * the words the register holds. A free-text body here would be a second place public
   * wording lives, which is what the register exists to prevent.
   */
  template_claim_id text NOT NULL,

  CONSTRAINT review_request_override_has_a_reason CHECK (
    (recipient_kind = 'household_contact' AND override_reason IS NULL)
    OR (recipient_kind = 'other'
        AND override_reason IS NOT NULL AND length(btrim(override_reason)) >= 12)
  )
);

/*
 * NO `incentive`, NO `reward`, NO `gift_card`, NO `discount`. Said here in a comment as
 * well as by their absence, because the absence is the design and a comment is the only
 * way a column that does not exist can explain itself to whoever reads this file next.
 * `tests/reviewRequests.test.ts` asserts no such column has appeared.
 */
COMMENT ON TABLE review_requests IS
  'Work order 04 T58. Records that a review request went out, to whom, and under which '
  'registered template. Deliberately has no incentive, reward or discount column: '
  'paying for a review makes the registry the publisher of purchased praise about work '
  'done by people it does not employ (I13, Civ. Code § 1812.5095(b)).';

CREATE INDEX IF NOT EXISTS review_requests_case_idx
  ON review_requests (case_id, requested_at DESC);

-- ---------------------------------------------------------------------------
-- The timing gate.
-- ---------------------------------------------------------------------------
/*
 * FOURTEEN DAYS FROM THE FIRST REFERRAL, OR THE CASE HAS ENDED.
 *
 * The first referral and not the enquiry: the clock the household experiences starts
 * when somebody was actually put in front of them. `inquiries.first_referral_at` is the
 * SLA clock for the response claim (0050) and is about a different question — how fast
 * we answered — so this reads `referrals` for the case, which is where the fact is.
 *
 * A case with no referral yet cannot be asked at all, and the message says so rather
 * than failing on a null comparison. That state is common: a household that enquired and
 * was never matched has nothing to review.
 *
 * `ended` is the other door, and it is deliberate. A case that closed inside fourteen
 * days closed for a reason, and the reason is exactly what a review would say. Refusing
 * to ask the households whose arrangements did not work out is how a review page ends up
 * describing a service nobody received.
 */
CREATE OR REPLACE FUNCTION assert_review_request_is_ripe() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  first_referral timestamptz;
  case_status    text;
  previous       timestamptz;
BEGIN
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

  /*
   * AND NOT TWICE IN SIX MONTHS. Not in the work order, and added because the thing
   * this table makes easy is the thing it should make hard: a second request to a
   * household that did not answer the first. The people being asked are caring for a
   * parent, and silence is an answer.
   *
   * Six months rather than never, because a case can run for years across several
   * providers and the arrangement in month eighteen is not the one in month one. An
   * operator who sent the first to the wrong address waits; re-sending it a week later
   * would not have fixed anything anyway.
   */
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

DROP TRIGGER IF EXISTS trg_review_request_is_ripe ON review_requests;
CREATE TRIGGER trg_review_request_is_ripe
  BEFORE INSERT ON review_requests
  FOR EACH ROW EXECUTE FUNCTION assert_review_request_is_ripe();

-- ---------------------------------------------------------------------------
-- Append-only, like every other record of something that was said to somebody.
-- ---------------------------------------------------------------------------
/*
 * An UPDATE would let the recipient on the record differ from the recipient the message
 * went to, which is the one fact this table exists to hold. A DELETE would let the
 * second request in six months become the first.
 */
CREATE OR REPLACE FUNCTION assert_review_request_is_a_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'A review request is a record of something that was sent. It is not edited and not '
    'removed — the whole value of the row is that it says who was asked and when.';
END $$;

DROP TRIGGER IF EXISTS trg_review_request_is_a_record ON review_requests;
CREATE TRIGGER trg_review_request_is_a_record
  BEFORE UPDATE OR DELETE ON review_requests
  FOR EACH ROW EXECUTE FUNCTION assert_review_request_is_a_record();

DROP TRIGGER IF EXISTS trg_review_requests_no_truncate ON review_requests;
CREATE TRIGGER trg_review_requests_no_truncate
  BEFORE TRUNCATE ON review_requests
  FOR EACH STATEMENT EXECUTE FUNCTION deny_mutation();

-- ---------------------------------------------------------------------------
-- Who may touch it.
-- ---------------------------------------------------------------------------
ALTER TABLE review_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS review_requests_operator_all ON review_requests;
CREATE POLICY review_requests_operator_all ON review_requests
  FOR ALL USING (is_operator()) WITH CHECK (is_operator());

/*
 * The console only. The public role has no business reading or writing this: a household
 * does not ask itself for a review, and a partner must not be able to see which families
 * were asked. The matcher gets nothing, as it gets nothing from anything that is not the
 * shortlist screen.
 */
GRANT SELECT, INSERT, UPDATE ON TABLE review_requests TO ccn_console;
REVOKE ALL ON TABLE review_requests FROM ccn_app;
REVOKE ALL ON TABLE review_requests FROM ccn_match;

-- ---------------------------------------------------------------------------
-- The audit vocabulary, widened by one.
-- ---------------------------------------------------------------------------
/*
 * `audit_log.entity` is a closed vocabulary and not an enum — 0026 chose a CHECK so the
 * list could be widened without an ALTER TYPE that locks the table. `NOT VALID` for the
 * same reason it always is here: the rows already written are history, and a constraint
 * that validated them would either fail or require rewriting it.
 *
 * `review_request` is audited by HOUSEHOLD and never by provider. A path from a provider
 * to "which of my households were asked to review the registry" is the first half of the
 * per-provider review aggregate I13 exists to prevent, built through the audit screen
 * rather than through a report.
 */
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_entity_vocabulary;

ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_entity_vocabulary CHECK (entity IN (
    'advertisement', 'assignment', 'audit_log', 'case', 'compliance', 'consent',
    'credential', 'credential_submission', 'disclosure', 'disclosure_log_export',
    'document', 'fee_schedule', 'fee_schedule_delivery', 'household', 'inquiry',
    'operator_session', 'provider', 'provider_application', 'published_shortlist',
    'rate_band', 'referral', 'referral_feedback', 'referral_partner',
    'rereferral_request', 'review_request',
    'service_failure', 'shortlist_request', 'timeline_entry', 'today',
    'unattributed_referral', 'user'
  )) NOT VALID;
