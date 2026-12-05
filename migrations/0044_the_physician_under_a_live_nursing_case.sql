-- The ordering physician cannot be cleared out from under a live nursing case.
--
-- WHY THE NAME IS LOAD-BEARING. § 1812.524 is the reason a private duty nursing case can
-- reach `referred` at all: a licensed physician ordered the care. Clearing the name
-- afterwards leaves a case running that could not have been referred — the record would
-- show a nurse in somebody's house and no order behind her.
--
-- `REG lib/queries/statutoryFacts.ts recordHouseholdFacts` refuses it, and has since
-- Block B. The database does not, so anything that writes `households` another way —
-- the public platform, a later feature, a psql prompt — can still empty it. NEXT.md has
-- carried "the trigger on `households` is still owed" since the application half landed.
--
-- WHOSE TYPE DECIDES, and this is the correction that made the original proposal wrong.
-- The shape first written down was a guard keyed on `SKILLED`, the care type. Chapter 7
-- attaches to the PERSON REFERRED, not to the word the case was filed under, so a live
-- case with an RN in the house and `companion` on the file would have passed it — and
-- that is precisely the case § 1812.524 covers. Migration 0029 settled this for the flag
-- on disclosures; this uses the same predicate, `chapter_7_applies(provider_type,
-- care_type)`, called rather than restated so the two cannot drift. The application half
-- already calls it; this is the same question asked by the schema.
--
-- WHAT IT REFUSES, narrowly: emptying a name that was there, while a case on that
-- household is `referred` or `active` and in Chapter 7. It does not require a physician
-- to exist, because an enquiry becomes a household long before anybody asks — and it
-- does not refuse a CORRECTION, which is the thing an operator legitimately needs to do.
-- Only going from a name to nothing, and only under a live nursing case.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION household_has_live_chapter_7_case(h_id uuid)
  RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
      FROM cases c
     WHERE c.household_id = h_id
       AND c.deleted_at IS NULL
       AND c.status IN ('referred', 'active')
       AND coalesce(
             -- Chapter 7 by the provider actually referred, where one has been.
             (SELECT bool_or(chapter_7_applies(p.type, c.care))
                FROM referrals r JOIN providers p ON p.id = r.provider_id
               WHERE r.case_id = c.id),
             -- No referral yet: fall back to the care type alone, which is what 0029's
             -- own predicate does with a NULL provider.
             chapter_7_applies(NULL, c.care))
  );
$$;

COMMENT ON FUNCTION household_has_live_chapter_7_case(uuid) IS
  'Does this household have a referred or active case that Chapter 7 reaches, judged by '
  'the provider referred rather than by the care type on the file? See migration 0044.';

CREATE OR REPLACE FUNCTION assert_physician_under_live_nursing() RETURNS trigger AS $$
BEGIN
  -- Only the transition from a name to nothing. btrim so that a row updated to spaces
  -- is the same act as one updated to NULL, which is how a form posts an emptied field.
  IF coalesce(btrim(OLD.physician_name), '') = '' THEN RETURN NEW; END IF;
  IF coalesce(btrim(NEW.physician_name), '') <> '' THEN RETURN NEW; END IF;

  IF household_has_live_chapter_7_case(NEW.id) THEN
    RAISE EXCEPTION
      'household % has a live private duty nursing case and § 1812.524 is why it could '
      'reach that status: an ordering physician was on the record. Correct the name '
      'instead of clearing it', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_physician_under_live_nursing
  BEFORE UPDATE OF physician_name ON households
  FOR EACH ROW EXECUTE FUNCTION assert_physician_under_live_nursing();
