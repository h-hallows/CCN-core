-- One disclosure row could back every referral in the table.
--
-- `referrals.disclosure_id` is NOT NULL REFERENCES disclosures(id) (0001:340), and the
-- comment beside it says "I3: no referral without a disclosure". The foreign key
-- delivers exactly that and nothing more: it proves a disclosure row exists, not that
-- it is this case's, not that it is about this provider, and not that it has been used
-- only once. A referral for the Oyelaran household could cite the disclosure given to
-- the Abernathys, and the register would read as compliant.
--
-- The correct pairing does exist — `makeReferral` inserts the disclosure and the
-- referral in one transaction, five lines apart, and passes the id it just got back.
-- That is the whole of the enforcement. I3 has been an invariant of one function in one
-- repository, and the database has been checking the wrong thing: that a row exists,
-- rather than that it is the right row.
--
-- § 1812.533(b)(4) and § 1812.5095(f) are both statements made to a particular
-- household about a particular person. A disclosure detached from either is not
-- evidence of anything, and the shape of this gap is that it produces a register which
-- looks complete under audit and is not.
--
-- NOT UNIQUE, deliberately. A second referral on the same case to the same provider —
-- re-referred after a declined first attempt — produces a second disclosure under I3,
-- so uniqueness on `disclosure_id` would be the right constraint; but the history in
-- this table predates the checks below and a UNIQUE index cannot be added NOT VALID.
-- The same-case-and-provider test is the one that catches the cross-household reuse
-- this migration exists for, and it binds on every row written from here on.

CREATE OR REPLACE FUNCTION assert_disclosure_matches_referral() RETURNS trigger AS $$
DECLARE d_case uuid; d_provider uuid; found boolean;
BEGIN
  -- I3 itself, said before the NOT NULL constraint gets to. A BEFORE INSERT trigger
  -- runs ahead of the column constraints, so without this a null disclosure_id would
  -- be reported as an unreadable disclosure rather than as a missing one.
  IF NEW.disclosure_id IS NULL THEN
    RAISE EXCEPTION 'a referral must cite the disclosure it was made under';
  END IF;

  SELECT true, case_id, for_provider_id INTO found, d_case, d_provider
    FROM disclosures WHERE id = NEW.disclosure_id;

  -- The foreign key guarantees the row exists, so an invisible one is RLS. Fails
  -- closed, for the reason 0013 gives and 0027 repeats: a check that cannot see its
  -- input must refuse rather than pass.
  IF NOT coalesce(found, false) THEN
    RAISE EXCEPTION
      'referral cites disclosure %, which this connection cannot read',
      NEW.disclosure_id;
  END IF;

  IF d_case IS DISTINCT FROM NEW.case_id THEN
    RAISE EXCEPTION
      'referral cites a disclosure recorded for a different case';
  END IF;

  -- A disclosure that does not record its subject cannot back a referral of anybody.
  -- Stated separately rather than left to IS DISTINCT FROM, which gets this right by
  -- accident: the rows 0027's backfill could not repair are exactly the rows where
  -- that subtlety decides whether a household's disclosure can be cited for a stranger.
  IF d_provider IS NULL THEN
    RAISE EXCEPTION
      'referral cites a disclosure that does not record which provider it was about';
  END IF;

  -- 0027 gave the disclosure a subject. This is the check it was added for: the
  -- household was told about a named person, and the referral must be of that person.
  IF d_provider IS DISTINCT FROM NEW.provider_id THEN
    RAISE EXCEPTION
      'referral cites a disclosure recorded for a different provider';
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_disclosure_matches_referral
  BEFORE INSERT ON referrals
  FOR EACH ROW EXECUTE FUNCTION assert_disclosure_matches_referral();

COMMENT ON COLUMN referrals.disclosure_id IS
  'I3: the disclosure this referral was made under. The foreign key proves a row '
  'exists; trg_disclosure_matches_referral (0028) proves it is this case''s and about '
  'this provider.';
