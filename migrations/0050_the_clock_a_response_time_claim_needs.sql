-- A response-time claim needs a denominator, and the denominator must not be typed in.
--
-- WHY THIS EXISTS. Work order 04 recommends publishing a response-time promise, because
-- nobody in this category has one and it is the second question every family asks. The
-- moment it is published § 1812.533(b)(1) attaches to it — and a response-time promise
-- nobody measures is the same shape as "total safety, compliance, and clinical
-- competence", which is the sentence on the live site this whole architecture is a
-- reaction to.
--
-- So the claim is registered in `src/claims/registry.ts` and WITHHELD until a measurement
-- supports it. This migration is the measurement's raw material.
--
-- WHAT IS DERIVED AND WHY IT MATTERS MORE THAN WHAT IS RECORDED. Three of these columns
-- are set by the transaction that makes them true, never by a person:
--
--   disclosure_at       <- the row written into `disclosures`
--   first_referral_at   <- the row written into `referrals`
--   outcome = 'engaged' <- a case for this family reaching `active`
--
-- A hand-entered metric rots two ways. It is forgotten, so the figure drifts downward
-- into nonsense and nobody can tell a fast month from an unrecorded one; and it is
-- editable, so the published promise is supported by a number its own author can move.
-- Deriving them means the figure is a by-product of the work rather than a second job,
-- and a page claiming twenty-four hours is bound to the same rows a regulator would read.
--
-- WHAT THE GUARD IS AND IS NOT. `trg_inquiry_derived_columns` refuses an UPDATE that
-- sets a derived column by hand. It is not a privilege boundary: the derivation
-- announces itself with a transaction-local GUC, and any role may set a custom GUC, so
-- a determined caller with write access can still do it. It is a guard against the
-- ordinary failure — an operator filling in a field to make a screen look right, or a
-- future migration backfilling a metric — which is the failure that actually happens.
-- Said plainly here rather than implied, because I16 is this codebase's standing lesson
-- about a control that was believed to be stronger than it was.
--
-- `first_contact_at` IS NOT DERIVED, and that is a real gap rather than an oversight.
-- Nothing in either application observes the registry telephoning a family back; the
-- console's convert and turn-away actions set it when they are the first touch, which is
-- a lower bound, and a figure read from it is a lower bound too. The alternative was to
-- leave the column out and publish nothing about first contact — which is worse, because
-- the after-hours claim in work order 04 T64 needs it and would otherwise be bound to
-- nothing at all.

-- ---------------------------------------------------------------------------
-- The vocabularies. Enums rather than text, so a channel nobody meant is a
-- constraint violation at the moment it is written and not a bucket in a report.
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE inquiry_channel AS ENUM ('web_form', 'phone', 'referral_partner', 'email');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE inquiry_outcome AS ENUM
    ('engaged', 'declined', 'no_fit', 'lapsed', 'out_of_scope');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE inquiries
  ADD COLUMN IF NOT EXISTS channel           inquiry_channel,
  ADD COLUMN IF NOT EXISTS first_contact_at  timestamptz,
  ADD COLUMN IF NOT EXISTS disclosure_at     timestamptz,
  ADD COLUMN IF NOT EXISTS first_referral_at timestamptz,
  ADD COLUMN IF NOT EXISTS outcome           inquiry_outcome,
  ADD COLUMN IF NOT EXISTS outcome_at        timestamptz;

/*
 * The backfill reads the row rather than guessing: an enquiry carrying a partner or a
 * referrer block came through a professional, and everything else came through the web
 * form, which is the only other channel either application can write today. A phone or
 * email enquiry is an operator entering one by hand, and none exist yet.
 */
UPDATE inquiries
   SET channel = CASE
         WHEN partner_id IS NOT NULL OR referrer IS NOT NULL THEN 'referral_partner'
         ELSE 'web_form'
       END::inquiry_channel
 WHERE channel IS NULL;

ALTER TABLE inquiries ALTER COLUMN channel SET DEFAULT 'web_form';
ALTER TABLE inquiries ALTER COLUMN channel SET NOT NULL;

COMMENT ON COLUMN inquiries.channel IS
  'How the enquiry arrived. Defaults to web_form, which is what both public forms write.';
COMMENT ON COLUMN inquiries.first_contact_at IS
  'The registry''s first human response. Operator-observed, so a lower bound.';
COMMENT ON COLUMN inquiries.disclosure_at IS
  'Derived: the § 1812.5095(f) disclosure recorded against this family''s case.';
COMMENT ON COLUMN inquiries.first_referral_at IS
  'Derived: the first referral written for this family. Never hand-entered — the '
  'response-time claim in the claims register is bound to it.';
COMMENT ON COLUMN inquiries.outcome IS
  'Where the enquiry ended. engaged is derived; the rest are the operator''s judgement.';

-- An enquiry that has been answered, and one that has not, are the two sets every figure
-- on the funnel screen is drawn from.
CREATE INDEX IF NOT EXISTS inquiries_first_referral_idx
  ON inquiries (received_at, first_referral_at);
CREATE INDEX IF NOT EXISTS inquiries_household_idx
  ON inquiries (household_id) WHERE household_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- The derivation. One function, three triggers, because the three events are
-- three different tables and the work each does is one UPDATE.
-- ---------------------------------------------------------------------------

/*
 * SECURITY DEFINER with a pinned search_path, for the same reason every cross-table
 * helper in this schema is: the trigger must update a row the writing role may not be
 * able to see under its own policies, and an unreadable row is an absent row to an
 * UPDATE. `ccn_app` writes `inquiries` from the public form and never reads another
 * family's; the derivation has to reach the enquiry behind a case regardless.
 */
CREATE OR REPLACE FUNCTION mark_inquiry_disclosed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('ccn.deriving_inquiry', '1', true);
  UPDATE inquiries i
     SET disclosure_at = NEW.disclosed_at
    FROM cases c
   WHERE c.id = NEW.case_id
     AND i.household_id = c.household_id
     AND i.disclosure_at IS NULL;
  PERFORM set_config('ccn.deriving_inquiry', '', true);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION mark_inquiry_referred() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('ccn.deriving_inquiry', '1', true);
  /*
   * `now()` as an INSTANT, which is the one form the clock rule permits: a referral
   * happened at a moment, and the hours between two moments is the measurement. A
   * calendar date here would make an 11pm referral and a 1am one the same day apart.
   */
  UPDATE inquiries i
     SET first_referral_at = now()
    FROM cases c
   WHERE c.id = NEW.case_id
     AND i.household_id = c.household_id
     AND i.first_referral_at IS NULL;
  PERFORM set_config('ccn.deriving_inquiry', '', true);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION mark_inquiry_engaged() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'active' AND (OLD.status IS DISTINCT FROM NEW.status) THEN
    PERFORM set_config('ccn.deriving_inquiry', '1', true);
    /*
     * Only `engaged` is derived. The other four outcomes are judgements an operator
     * makes about a family who stopped replying or wanted something this registry does
     * not do, and no row in this database records them — inferring `lapsed` from silence
     * would be the system deciding what happened to somebody.
     */
    UPDATE inquiries i
       SET outcome = 'engaged', outcome_at = now()
      FROM cases c
     WHERE c.id = NEW.id
       AND i.household_id = c.household_id
       AND i.outcome IS NULL;
    PERFORM set_config('ccn.deriving_inquiry', '', true);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_inquiry_disclosed ON disclosures;
CREATE TRIGGER trg_inquiry_disclosed
  AFTER INSERT ON disclosures
  FOR EACH ROW EXECUTE FUNCTION mark_inquiry_disclosed();

DROP TRIGGER IF EXISTS trg_inquiry_referred ON referrals;
CREATE TRIGGER trg_inquiry_referred
  AFTER INSERT ON referrals
  FOR EACH ROW EXECUTE FUNCTION mark_inquiry_referred();

DROP TRIGGER IF EXISTS trg_inquiry_engaged ON cases;
CREATE TRIGGER trg_inquiry_engaged
  AFTER UPDATE OF status ON cases
  FOR EACH ROW EXECUTE FUNCTION mark_inquiry_engaged();

-- ---------------------------------------------------------------------------
-- The guard. A derived column is set by its transaction or not at all.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_inquiry_metrics_are_derived() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('ccn.deriving_inquiry', true), '') = '1' THEN
    RETURN NEW;
  END IF;

  IF NEW.first_referral_at IS DISTINCT FROM OLD.first_referral_at THEN
    RAISE EXCEPTION
      'inquiries.first_referral_at is derived from the referral that caused it, and the '
      'published response-time claim is bound to it. Write a referral; do not write this '
      'column.';
  END IF;
  IF NEW.disclosure_at IS DISTINCT FROM OLD.disclosure_at THEN
    RAISE EXCEPTION
      'inquiries.disclosure_at is derived from the § 1812.5095(f) disclosure recorded '
      'against the case. Record the disclosure; do not write this column.';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_inquiry_derived_columns ON inquiries;
CREATE TRIGGER trg_inquiry_derived_columns
  BEFORE UPDATE OF first_referral_at, disclosure_at ON inquiries
  FOR EACH ROW EXECUTE FUNCTION assert_inquiry_metrics_are_derived();

COMMENT ON FUNCTION assert_inquiry_metrics_are_derived() IS
  'Refuses a hand-written value in a derived metric column. Not a privilege boundary — '
  'the derivation announces itself with a transaction-local GUC and any role may set '
  'one — but it stops the ordinary case: a field filled in to make a screen look right.';
