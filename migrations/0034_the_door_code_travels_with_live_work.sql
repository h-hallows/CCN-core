-- `cases.household_profile` was readable by every provider ever referred to the case.
--
-- That column is the one field a household writes, and what it holds is: the gate code,
-- which entrance to use, the time she wakes, what not to talk about, that his wife died
-- in March. The seed's own examples read "Gate code at the Comstock gate", "Enters
-- through the side door, not the front", "His wife passed in March and he does not want
-- to talk about it".
--
-- It is written for the person who is actually coming to the house. `cases_provider_select`
-- (0003) grants row access on the strength of `provider_referred_to_case()`, which has
-- no outcome and no end-date term — so a provider who declined the referral, or whose
-- engagement ended a year ago, kept read access to it permanently.
--
-- WHY THIS IS NOT A ROW POLICY. Row-level security decides rows, not columns, and the
-- provider legitimately needs the row: `/pro/engagements` lists everything they have been
-- referred to, with the care type, the hours and the date, and that is correct. Narrowing
-- `cases_provider_select` to live engagements would take the whole history away to
-- protect one column. Column privileges cannot help either, because the household and the
-- provider are the same Postgres role — `ccn_app` — and differ only by their claim.
--
-- So the column stops being readable at all, and one function decides who may have it.
-- That is the shape 0010 already used for `case_area_for_provider`: a SECURITY DEFINER
-- function is the only place in this schema that can apply a rule finer than a row.
--
-- ONE FUNCTION, NOT TWO. The household's own read goes through it as well. Two functions
-- would be two statements of "who may read the door code", and the second one to be
-- edited would be the one that was wrong.

CREATE OR REPLACE FUNCTION household_profile_for(c uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT k.household_profile
      FROM cases k
     WHERE k.id = c
       AND (
         -- The household that wrote it. Their own words, always.
         (current_household() IS NOT NULL AND k.household_id = current_household())
         -- Or a provider who is actually working in that house: engaged, and the
         -- engagement not ended. A declined referral and a finished one both fail this.
         OR (current_provider() IS NOT NULL
             AND k.ended_on IS NULL
             AND EXISTS (
               SELECT 1 FROM referrals r
                WHERE r.case_id = c
                  AND r.provider_id = current_provider()
                  AND r.outcome = 'engaged'))
         -- Or the operator, who arranges the cover and reads it to the person going.
         OR is_operator()
       );
  $$;

COMMENT ON FUNCTION household_profile_for(uuid) IS
  'Who may read cases.household_profile: the household that wrote it, a provider '
  'currently engaged on a case that has not ended, and the operator. SELECT on the '
  'column is revoked from ccn_app, so this is the only path for a portal caller.';

-- ---------------------------------------------------------------------------
-- And the column itself.
-- ---------------------------------------------------------------------------
--
-- SELECT only. UPDATE stays, because `cases_household_update_guard` (0013) already
-- restricts a household's UPDATE on `cases` to this one column and nothing else — so
-- taking the UPDATE privilege away would remove the only write a household has.
--
-- `ccn_app` is the role both portals drop to. The operator connects as the owner, which
-- a REVOKE on another role does not touch, and `household_profile_for` covers them in
-- any case for the paths that use it.

-- A COLUMN REVOKE DOES NOT OVERRIDE A TABLE GRANT, and the first draft of this migration
-- got that wrong. 0003 issued `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA
-- public TO ccn_app`, a table-level privilege, and
-- `REVOKE SELECT (household_profile) ON cases` left it untouched — the test asserting
-- `information_schema.column_privileges` held no row for it failed, which is the only
-- reason this is right now.
--
-- So the table grant goes and the columns come back one at a time, generated from the
-- catalogue rather than listed, because a hand-written list is a list that will be short
-- by one the next time somebody adds a column.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
    INTO cols
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'cases'
     AND column_name <> 'household_profile';

  REVOKE SELECT ON cases FROM ccn_app;
  EXECUTE format('GRANT SELECT (%s) ON cases TO ccn_app', cols);
END $$;

-- A later migration that re-runs a table-wide grant on `cases` silently re-opens this.
-- Several existing migrations do exactly that per table, so it is a realistic accident
-- rather than a hypothetical one, and tests/rls.test.ts fails if it happens — both that
-- the column has no grant and that every other column still does, since a revoke that
-- took away more than it meant to would break the portals instead.
COMMENT ON COLUMN cases.household_profile IS
  'The household''s own words about the routine, the access and the person. Holds door '
  'codes. SELECT is revoked from ccn_app: read it through household_profile_for(id). A '
  'table-wide GRANT SELECT ON cases TO ccn_app would undo that.';
