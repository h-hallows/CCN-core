-- § 1812.533(b)(4) has two sentences, and only one of them was ever gated.
--
-- The first says the registry must disclose, in writing, that it is a nurses' registry
-- and what that means. The second is the only explicitly timed obligation in the whole of
-- Chapter 7:
--
--   "...the address and telephone number of the agencies to which complaints may be
--    made shall be provided to all patients prior to the time they are under the care of
--    any nursing services personnel."
--
-- `disclosures.complaint_contacts_sent_on` (migration 0004) is where that delivery is
-- recorded, it has been immutable-once-set since the same migration, and NOTHING HAS EVER
-- READ IT. `assert_nurse_disclosure` reads `nurse_disclosure_sent_on` alone; a grep across
-- all three repositories finds the column in the console's writer, in the portal's display
-- code, and in the guard's settable-column list. Not in a single predicate.
--
-- So the state the schema permitted: the residence disclosure recorded, the case
-- transitioned to `active`, the nurse in the house, and the complaint contacts never
-- provided — which is the one sentence in Chapter 7 with a deadline attached, missed.
--
-- SAME CONDITION AS ITS SIBLING, deliberately. `nurse_disclosure_required` is derived by
-- 0027 from the provider actually referred, because Chapter 7 attaches to the PERSON
-- referred rather than to the care type on the file. The complaint contacts are owed to
-- the same patients, on the same trigger, so they are gated on the same flag rather than
-- on a second one that could drift from it.
--
-- WHAT THIS BLOCKS TODAY, STATED PLAINLY. `CCN-external/content/statutory/
-- complaint-contacts.ts` is `unfilled` — counsel has not supplied the two agencies — so
-- no disclosure can honestly record this delivery, so no case can reach `active` while
-- that is true. V1-REVIEW.md § 4.8 already recorded the documents as undeliverable and
-- treated it as a launch blocker. This migration is that blocker becoming structural
-- instead of a sentence in a review: the alternative is a database that lets care begin
-- in a state the statute forbids, and a console that cannot tell.
--
-- FAIL CLOSED, like the sibling. `bool_or` over an empty set is NULL, and the NULL case
-- is already refused one message earlier for a case with no disclosures at all.

CREATE OR REPLACE FUNCTION assert_nurse_disclosure() RETURNS trigger
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  outstanding boolean;
  contacts_outstanding boolean;
BEGIN
  IF NEW.status = 'active'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    SELECT bool_or(d.nurse_disclosure_required
                   AND d.nurse_disclosure_sent_on IS NULL),
           bool_or(d.nurse_disclosure_required
                   AND d.complaint_contacts_sent_on IS NULL)
      INTO outstanding, contacts_outstanding
      FROM disclosures d
     WHERE d.case_id = NEW.id;

    IF outstanding IS NULL THEN
      RAISE EXCEPTION
        'Case % cannot start: no disclosure has been recorded on it, so no referral has '
        'been made — I3', NEW.id;
    END IF;

    IF outstanding THEN
      RAISE EXCEPTION
        'Case % cannot start: nurses'' registry disclosure not yet delivered to the patient',
        NEW.id;
    END IF;

    -- Third message rather than a fourth condition folded into the second. An operator
    -- who has sent the residence disclosure and not the complaint contacts has done one
    -- of two different things, and a gate that says "disclosure outstanding" for both
    -- sends them back to the screen they have already filled in.
    IF coalesce(contacts_outstanding, true) THEN
      RAISE EXCEPTION
        'Case % cannot start: § 1812.533(b)(4) complaint contacts not yet provided to '
        'the patient, and that one is owed BEFORE the nurse is in the house', NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

COMMENT ON FUNCTION assert_nurse_disclosure() IS
  '§ 1812.533(b)(4), both sentences: a case cannot reach active while an armed '
  'disclosure on it is undelivered OR while its complaint contacts have not been '
  'provided. The second is the only explicitly timed obligation in Chapter 7 and had no '
  'gate at all until migration 0047. SECURITY DEFINER so visibility is not part of the '
  'answer, and the scalar bool_or means a case with no disclosures is refused too — I3.';
