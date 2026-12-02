-- `assert_nurse_disclosure` says it fails closed and does not. `coalesce(x, true)` over
-- an `EXISTS` is a no-op, because `EXISTS` never returns NULL.
--
-- 0013 wrote, twice, that the gate "fails CLOSED when the caller cannot read
-- `disclosures`, matching assert_physician_for_skilled rather than differing from it".
-- The mechanism was `coalesce(outstanding, true)` around a `SELECT EXISTS (...) INTO
-- outstanding`. `EXISTS` is false for no matching rows and false for no VISIBLE rows —
-- it cannot be NULL — so the coalesce has never changed an answer, and a caller who
-- cannot read the table through row-level security gets `false`, which is "nothing
-- outstanding", which is the gate opening.
--
-- The sibling it claimed to match is genuinely closed, by a different shape:
-- `assert_physician_for_skilled` does `SELECT physician_name INTO phys FROM households`
-- and then tests `phys IS NULL`, and a row that is filtered away leaves the variable
-- NULL. Scalar SELECT INTO carries invisibility; EXISTS does not.
--
-- It did not matter until this month, because nothing had ever set
-- `nurse_disclosure_required` and the gate could not fire at all (0027). Now it fires,
-- so the claim is load-bearing and has to be made true or deleted. Made true, two ways:
--
--  1. SECURITY DEFINER, so the derivation runs as the owner and sees the whole table.
--     Visibility stops being a question rather than being guessed at. The function reads
--     `disclosures` and `cases` and returns a boolean, so there is nothing for a caller
--     to extract through it.
--  2. The scalar form, so that if the row ever is invisible — a future policy, a
--     different owner — the variable is NULL and the gate closes on it.
--
-- Both, because 1 makes the current behaviour right and 2 makes the comment true for the
-- next reader as well. `SET search_path = public` because SECURITY DEFINER without it is
-- the standard way to hand somebody the owner's rights.

CREATE OR REPLACE FUNCTION assert_nurse_disclosure() RETURNS trigger
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE outstanding boolean;
BEGIN
  IF NEW.status = 'active'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    /*
     * The scalar form. `bool_or(...)` over an empty set is NULL, not false — which is
     * the distinction `EXISTS` cannot express and the reason the coalesce below is now
     * doing work rather than describing an intention.
     *
     * No row at all means the case has no disclosures, which for a case reaching
     * `active` is itself a reason to refuse: I3 makes a disclosure the precondition for
     * a referral, so a case with none has never been referred to anybody.
     */
    SELECT bool_or(d.nurse_disclosure_required
                   AND d.nurse_disclosure_sent_on IS NULL)
      INTO outstanding
      FROM disclosures d
     WHERE d.case_id = NEW.id;

    /*
     * TWO REASONS, TWO MESSAGES.
     *
     * NULL here means no disclosures on the case at all — and because this function is
     * SECURITY DEFINER it means that for certain, rather than meaning "none this caller
     * can see". A case with no disclosure has never been referred to anybody: I3 makes
     * the disclosure the precondition for the referral, and `active` follows `referred`.
     * So it is refused, and it is refused for that reason rather than under a message
     * about a nurses'-registry disclosure nobody is owed.
     *
     * Only a transition into `active` reaches here, so an imported case that is already
     * active is not locked out of anything by this.
     */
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
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

COMMENT ON FUNCTION assert_nurse_disclosure() IS
  '§ 1812.533(b)(4): a case cannot reach active while an armed disclosure on it is '
  'undelivered. SECURITY DEFINER so visibility is not part of the answer, and the '
  'scalar bool_or means a case with no disclosures at all is refused too — I3 makes a '
  'disclosure the precondition for a referral.';
