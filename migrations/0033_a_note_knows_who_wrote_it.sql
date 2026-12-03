-- `timeline_entries.provider_id` is the provider the entry is ABOUT, and a policy read
-- it as the provider who WROTE it.
--
-- Two defects in one policy area, and they compound.
--
-- (a) `timeline_provider_select_own` (0011) is `provider_id = current_provider()`. Its
--     own comment three lines above says "a provider reads their own notes". The column
--     does not mean that. The seed writes operator entries with `provider_id` set and
--     `author = 'operator'`, including `type = 'disclosure'` bodies that name the
--     household's decision-maker and what was said to them. So a provider reads the
--     registry's disclosure notes about the family they were referred to — including
--     the operator's own free-text observations.
--
-- (b) `timeline_provider_insert` (0003) constrains `type`, `provider_id` and the case.
--     It says nothing about `author` or `at`. `timeline_entries.at` carries the comment
--     "server-set, never client-supplied" (0001:308) and nothing has ever enforced it.
--     So a provider could insert `author = 'operator'` at any timestamp they chose, and
--     because the table is append-only the entry is then uncorrectable — inside the
--     § 1812.5095(f) evidence chain, which is the record the registry's position rests
--     on.
--
-- The fix for both is the same fact, recorded: WHO WROTE THIS. It cannot be derived
-- from `author`, which is free text and has held 'operator', 'intake', 'seed', 'test'
-- and operators' display names. It cannot be derived from `provider_id`, which means
-- something else. So it is two new columns, set server-side from the session claim and
-- never from the payload.

ALTER TABLE timeline_entries
  ADD COLUMN authored_by_role user_role,
  ADD COLUMN authored_by_id   uuid;

COMMENT ON COLUMN timeline_entries.authored_by_role IS
  'Who wrote this entry, from the session claim. Set by trg_timeline_authorship and '
  'never accepted from the caller. Distinct from provider_id, which is who the entry '
  'is ABOUT — reading one as the other is the bug 0033 exists to fix.';

COMMENT ON COLUMN timeline_entries.authored_by_id IS
  'The provider, household or partner that wrote it, where the author is one. NULL for '
  'an operator: there is no row in these tables for the registry itself, and '
  'app.operator_id is a text label rather than a key.';

-- The rows that predate the columns. `author` is free text, so this is the honest
-- reading of it rather than a reconstruction: the four system values are the registry
-- writing, and anything else cannot be attributed from here and is left NULL for the
-- NOT VALID check to report.
--
-- `trg_tl_append_only` refuses every UPDATE on this table — 0001, `deny_mutation()`,
-- the oldest guard in the schema — so this statement cannot run on a database that has
-- timeline rows. Every database it has run on was empty at the time, where a row-level
-- trigger on zero rows never fires. See the note in 0027 beside the same mistake.
ALTER TABLE timeline_entries DISABLE TRIGGER trg_tl_append_only;

UPDATE timeline_entries
   SET authored_by_role = 'operator'
 WHERE authored_by_role IS NULL
   AND author IN ('operator', 'intake', 'seed', 'test');

ALTER TABLE timeline_entries ENABLE TRIGGER trg_tl_append_only;

ALTER TABLE timeline_entries
  ADD CONSTRAINT timeline_entries_name_their_author
    CHECK (authored_by_role IS NOT NULL) NOT VALID;

CREATE INDEX timeline_authored_by_idx ON timeline_entries (authored_by_id)
  WHERE authored_by_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Authorship is derived, and `at` is the server's.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_timeline_authorship() RETURNS trigger AS $$
DECLARE role_name user_role;
BEGIN
  role_name := current_role_name();

  -- Fails closed. An entry in the § 1812.5095(f) chain that cannot say who wrote it is
  -- worth less than no entry, because it is indistinguishable from one that can.
  IF role_name IS NULL THEN
    RAISE EXCEPTION
      'a timeline entry must be written by an identified session; this connection '
      'asserts no role';
  END IF;

  NEW.authored_by_role := role_name;
  NEW.authored_by_id := CASE role_name
    WHEN 'provider'  THEN current_provider()
    WHEN 'household' THEN current_household()
    WHEN 'partner'   THEN current_partner()
    ELSE NULL                         -- the operator; see the column comment
  END;

  /*
   * `at` BELONGS TO THE SERVER FOR EVERY ROLE BUT THE OPERATOR.
   *
   * 0001 said "server-set, never client-supplied" and nothing enforced it, so a
   * provider could date an entry whenever they liked and append-only then made it
   * permanent. Overwritten rather than refused, because a client that sends a timestamp
   * is usually a client echoing a row back, not an attack, and the right answer in both
   * cases is the same: now().
   *
   * The operator keeps the ability deliberately. The console never passes `at` —
   * `insertTimeline` does not take one — and the seed does, because it is fabricating a
   * history and a sheet stamped today against a referral dated two months ago would
   * read on the register as an entry filed two months late. Taking it away would make
   * the only realistic fixture of a case with a past impossible to build.
   */
  IF role_name <> 'operator' THEN
    NEW.at := now();
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_timeline_authorship
  BEFORE INSERT ON timeline_entries
  FOR EACH ROW EXECUTE FUNCTION set_timeline_authorship();

-- ---------------------------------------------------------------------------
-- The policies, keyed on authorship rather than on subject.
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS timeline_provider_select_own ON timeline_entries;

CREATE POLICY timeline_provider_select_own ON timeline_entries
  FOR SELECT USING (
    current_role_name() = 'provider'
    -- Their own notes, which is what 0011's comment claimed and its predicate did not.
    -- An operator's entry about this provider is the registry's record, not theirs, and
    -- the disclosure bodies in it name the household's decision-maker.
    --
    -- The role term is redundant today and kept deliberately: `authored_by_id` holds a
    -- provider id only when a provider wrote the entry, because the trigger fills it
    -- from `current_provider()` and from nothing else. Deleting it leaves the suite
    -- green, which was checked. It is here so that a later role whose key could collide
    -- with a provider's — a second provider-like table, a merged identity — does not
    -- silently widen this policy.
    AND authored_by_role = 'provider'
    AND authored_by_id = current_provider()
  );

-- And a provider cannot sign an entry as somebody else. `author` is free text that
-- reaches the console's own screens, so 'operator' in it reads as the registry speaking.
DROP POLICY IF EXISTS timeline_provider_insert ON timeline_entries;

CREATE POLICY timeline_provider_insert ON timeline_entries
  FOR INSERT WITH CHECK (
    current_role_name() = 'provider'
    AND provider_id = current_provider()
    AND type = 'note'
    AND provider_referred_to_case(timeline_entries.case_id)
    -- Refused rather than overwritten, unlike `at`. A caller naming themselves as the
    -- registry is not an echo of a row, and silently rewriting the claim would leave
    -- the console showing an entry whose author field nobody chose.
    AND author NOT IN ('operator', 'intake', 'seed', 'test', 'system', 'registry')
  );
