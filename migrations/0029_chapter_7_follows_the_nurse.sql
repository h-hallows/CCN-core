-- Chapter 7 applies to who was referred, not to the word on the case file.
--
-- `PERMITTED` in domain/match.ts allows an RN or LVN for companionship, personal care,
-- respite and overnight newborn care. That is correct scope of practice: a registered
-- nurse may sit with somebody. None of those four care types is in `SKILLED`, and every
-- Chapter 7 gate in this schema keyed on the care type:
--
--   assert_physician_for_skilled   (0001, widened 0013)  c.care IN (three types)
--   assert_assignment_logged       (0023)                c.care IN (three types)
--   derive_nurse_disclosure_required (0027)              the provider half only
--
-- So an RN referred for overnight newborn care got no § 1812.524 physician check, no
-- § 1812.529 assignment log entry and — before 0027 — no § 1812.533(b)(4) residence
-- disclosure. Three obligations switched off by a dropdown. §§ 1812.524–1812.533 are a
-- nurses' registry statute; not one of them contains an exemption for the category the
-- enquiry was filed under.
--
-- TWO GATES, NOT ONE. The physician check lives on `cases`, and at the moment a case
-- transitions to `referred` nobody has been referred yet — there is no provider to ask
-- about. So the care-type check on `cases` stays exactly as it is, as the earliest
-- refusal available, and a second check goes on `referrals`, where the person is known.
-- That is also where § 1812.524 actually bites: the order has to exist before the nurse
-- is sent, and the referral is the sending.

-- ---------------------------------------------------------------------------
-- The predicate, in one place.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION chapter_7_applies(p_type provider_type, p_care care_type)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  -- The mirror of chapter7Applies() in src/domain/care.ts. tests/assignment.test.ts
  -- reads both and fails if they part company: two definitions of "private duty
  -- nursing" means referrals the database demands a log sheet for and the console
  -- waves past, which is how this gap was reached in the first place.
  --
  -- coalesce on both halves. A NULL provider type means nobody has been chosen yet,
  -- and `NULL OR false` is NULL, which every IF in plpgsql reads as not-applicable.
  SELECT coalesce(p_type IN ('RN', 'LVN'), false)
      OR coalesce(p_care IN ('skilled_nursing', 'post_surgical', 'hospice_support'),
                  false);
$$;

COMMENT ON FUNCTION chapter_7_applies(provider_type, care_type) IS
  'Whether Civil Code ch. 7 §§ 1812.524-1812.533 applies: by the referred provider''s '
  'type, or by the care type, whichever reaches it. Mirrors chapter7Applies() in '
  'src/domain/care.ts; tests/assignment.test.ts fails if they disagree.';

-- ---------------------------------------------------------------------------
-- § 1812.529 — the log sheet follows the nurse.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION assert_assignment_logged() RETURNS trigger AS $$
DECLARE
  applies boolean;
  sheets  int;
BEGIN
  -- Was: c.care IN (three types), which is now one half of chapter_7_applies. The
  -- referral names the provider, so this trigger has always had the fact it needed.
  SELECT chapter_7_applies(p.type, c.care)
    INTO applies
    FROM cases c
    JOIN providers p ON p.id = NEW.provider_id
   WHERE c.id = NEW.case_id;

  IF NOT coalesce(applies, true) THEN
    RETURN NULL;   -- Not a nurses' registry assignment. § 1812.529 does not reach it.
  END IF;
  -- coalesce to TRUE: no row means the case or the provider is unreadable from here,
  -- and an unreadable input is a reason to demand the sheet, not to waive it. 0013 took
  -- the opposite default out of the two sibling triggers for the same reason.

  SELECT count(*) INTO sheets FROM assignment_log WHERE referral_id = NEW.id;
  IF sheets = 0 THEN
    RAISE EXCEPTION
      'Civil Code 1812.529: a private duty nursing referral must be entered in the '
      'assignment log in the same transaction (referral %)', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NULL;
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- § 1812.524 — the physician's order follows the nurse.
-- ---------------------------------------------------------------------------
--
-- `assert_physician_for_skilled` on `cases` is unchanged: at a status transition there
-- is no provider yet, so the care type is all it can read, and it stays the earliest
-- refusal. This is the second gate, on the referral, where the nurse is named.

CREATE OR REPLACE FUNCTION assert_physician_for_referral() RETURNS trigger AS $$
DECLARE phys text; applies boolean;
BEGIN
  SELECT chapter_7_applies(p.type, c.care), h.physician_name
    INTO applies, phys
    FROM cases c
    JOIN households h ON h.id = c.household_id
    JOIN providers p ON p.id = NEW.provider_id
   WHERE c.id = NEW.case_id;

  -- Fails closed on an unreadable case, household or provider, for the reason above.
  IF NOT coalesce(applies, true) THEN RETURN NEW; END IF;

  IF phys IS NULL OR btrim(phys) = '' THEN
    RAISE EXCEPTION
      'Civil Code 1812.524: % cannot be referred to this household without an ordering '
      'physician on the household record', NEW.provider_id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_physician_for_referral
  BEFORE INSERT ON referrals
  FOR EACH ROW EXECUTE FUNCTION assert_physician_for_referral();

-- ---------------------------------------------------------------------------
-- § 1812.533(b)(4) — and the disclosure with them.
-- ---------------------------------------------------------------------------
--
-- 0027 derived the flag from the provider's type alone, which was the missing half.
-- This adds the other: a case filed as skilled nursing arms its disclosure even where
-- the provider named is not a nurse, so the three gates now agree on one predicate
-- rather than on two overlapping ones.

CREATE OR REPLACE FUNCTION derive_nurse_disclosure_required() RETURNS trigger AS $$
DECLARE needs boolean;
BEGIN
  IF NEW.for_provider_id IS NULL THEN
    RAISE EXCEPTION
      'a disclosure must name the provider it was given about before the nurses'' '
      'registry requirement can be derived';
  END IF;

  SELECT chapter_7_applies(p.type, c.care)
    INTO needs
    FROM providers p, cases c
   WHERE p.id = NEW.for_provider_id AND c.id = NEW.case_id;

  -- No row. The foreign keys guarantee both exist, so this is RLS: the connection
  -- inserting the disclosure cannot read the provider or the case it names. A
  -- derivation that cannot see its input must refuse, not guess.
  IF needs IS NULL THEN
    RAISE EXCEPTION
      'disclosure names provider % on case %, which this connection cannot read: the '
      'nurses'' registry requirement cannot be derived',
      NEW.for_provider_id, NEW.case_id;
  END IF;

  NEW.nurse_disclosure_required := needs;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
