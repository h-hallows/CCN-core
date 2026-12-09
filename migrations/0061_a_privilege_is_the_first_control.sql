-- 0061 — a privilege is the first control and a trigger is the second.
--
-- 0040 states the principle exactly, and then does not apply it:
--
--   "The compliance tables are append-only and their triggers say so, but a trigger is a
--    second opinion: without the GRANT the statement is refused before any trigger is
--    consulted."
--
-- 0040:67 grants DELETE on `sessions` alone, which is that reasoning applied. 0040:56 is
-- `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ccn_console`, which is
-- the same reasoning not applied to UPDATE. So every append-only table in this schema --
-- `audit_log` included, the record that answers "who read this household" -- has one
-- layer where DELETE has two.
--
-- This migration is about controls that are a layer thinner than the posture written
-- beside them. None of it is a live confidentiality break; all of it is a privilege that
-- exists for no caller, or a column with no bound, in a place where the schema's own
-- comments say there should be one.

-- ---------------------------------------------------------------------------
-- 1. The matcher's grant on `cases` re-opened the door codes.
-- ---------------------------------------------------------------------------
--
-- 0034 revoked `SELECT (household_profile)` from everybody and made
-- `household_profile_for(case_id)` the only path, because that column holds the gate
-- code, which entrance to use, when somebody wakes, and what not to talk about. Its
-- closing comment predicted precisely what happened next:
--
--   "A later migration that re-runs a table-wide grant on `cases` silently re-opens
--    this. Several existing migrations do exactly that per table, so it is a realistic
--    accident rather than a hypothetical one, and `tests/rls.test.ts` fails if it
--    happens."
--
-- It did not fail, because the assertion was scoped to one grantee -- `grantee =
-- 'ccn_app'` -- and the migration that re-opened it granted to a different role.
-- 0052:96 is `GRANT SELECT ON TABLE cases TO ccn_match`, table-wide, so the matching
-- role has held SELECT on the door codes ever since. 0053 got the same situation right
-- one migration later and said why ("Column-level, not table-level: `GRANT SELECT ON
-- cases TO ccn_app` would put `household_profile` back"), so the rule was known and
-- applied on one path and not the other.
--
-- Not an active leak: `screenCase()` selects named columns and not that one. It is a
-- standing privilege waiting for the next `SELECT *`.
--
-- COLUMN LIST GENERATED, NOT TYPED. A hand-written list goes stale the first time a
-- column is added, and a screen breaks for a reason nobody connects to this file. A
-- generated list means the deny list is the thing being maintained, which is the thing
-- that is actually a decision.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
    INTO cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'cases'
     AND column_name <> 'household_profile';

  IF cols IS NULL THEN
    RAISE EXCEPTION 'cases has no columns, which cannot be true';
  END IF;

  -- The table-level grant must go first: PostgreSQL will not let a column-level REVOKE
  -- cut into a table-level privilege, so revoking `SELECT (household_profile)` alone
  -- would have reported success and changed nothing.
  REVOKE SELECT ON TABLE cases FROM ccn_match;
  EXECUTE format('GRANT SELECT (%s) ON TABLE cases TO ccn_match', cols);
END $$;

-- ---------------------------------------------------------------------------
-- 2. UPDATE on every table whose trigger refuses every UPDATE.
-- ---------------------------------------------------------------------------
--
-- Derived from the catalogue rather than listed, so the next append-only table that
-- picks up a blanket grant is covered by this statement having been written once.
--
-- The predicate is deliberately narrow: a BEFORE UPDATE row trigger whose function
-- refuses unconditionally. Tables where UPDATE is legitimate on an allow-list are left
-- alone and must be -- `referrals` (outcome fields), `disclosures` (the written
-- follow-up), `documents` (redaction), `advertising_log` (withdrawal), `fee_schedules`
-- (the guard), `consents` (revocation). Revoking UPDATE there would break a screen.
DO $$
DECLARE t text; n integer := 0;
BEGIN
  FOR t IN
    SELECT DISTINCT c.relname
      FROM pg_trigger tg
      JOIN pg_class c ON c.oid = tg.tgrelid
      JOIN pg_proc p ON p.oid = tg.tgfoid
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public'
       AND NOT tg.tgisinternal
       AND (tg.tgtype & 16) <> 0   -- UPDATE
       AND (tg.tgtype & 2) <> 0    -- BEFORE
       AND p.prosrc !~ 'RETURN (NEW|OLD)'  -- refuses rather than adjusts
  LOOP
    EXECUTE format('REVOKE UPDATE ON TABLE %I FROM ccn_app', t);
    EXECUTE format('REVOKE UPDATE ON TABLE %I FROM ccn_console', t);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'revoked surplus UPDATE on % append-only tables', n;
  IF n = 0 THEN
    RAISE EXCEPTION
      'no append-only table was found, so this migration did nothing. The catalogue '
      'query is wrong, not the schema.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. A table is a decision, so a new one does not arrive pre-granted.
-- ---------------------------------------------------------------------------
--
-- 0003:374 set a default privilege handing `SELECT, INSERT, UPDATE` on every FUTURE
-- table to `ccn_app` -- the role the unauthenticated front door runs as. 0040:71 refused
-- the same pattern for `ccn_console` in as many words ("a TABLE is a decision") and left
-- this one in place.
--
-- It has already happened once, and 0056:171 records it: "`ccn_app` arrived with INSERT
-- on this table without anybody granting it: a default privilege in this schema hands
-- write access on every new table to that role." Harmless so far because all 43 tables
-- do carry ENABLE + FORCE + a policy. The next one added without a policy is public.
--
-- The sequence default privilege stays, for the reason 0040:71 gives: a sequence is not
-- a decision, and an INSERT that cannot reach its own sequence fails for a reason
-- nobody connects to a grant.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE ON TABLES FROM ccn_app;

-- Existing grants are point-in-time and are untouched above: this changes what the NEXT
-- table arrives holding, which is the whole point.

-- ---------------------------------------------------------------------------
-- 4. A policy that cannot evaluate false is written so nobody cites it as a predicate.
-- ---------------------------------------------------------------------------
--
-- 0057:140 is `WITH CHECK (current_role_name() IS NOT NULL OR true)`. `X OR true` is
-- `true`; the first half is dead. The intent -- anonymous writes, no reads -- is right
-- and is what the table's CHECKs enforce. The problem is that it reads as a guard, and
-- it is the same shape as the defect 0036 exists to fix: a gate that "claimed to fail
-- closed" and did not. The next reader will cite this policy as the control.
DROP POLICY IF EXISTS site_events_app_insert ON site_events;
CREATE POLICY site_events_app_insert ON site_events
  -- Deliberately unconditional. The front door writes these with no session at all, so
  -- there is no claim to check; what constrains the row is the column CHECKs above and
  -- `readSiteEvent` in core. No SELECT policy exists for this role, which is the half
  -- that matters: a visitor may add to the funnel and may not read it.
  FOR INSERT WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- 5. `households.cr_area` may not hold the machine slug.
-- ---------------------------------------------------------------------------
--
-- `src/domain/areas.ts` calls this the worst bug shape in the system, in its own words:
-- a household whose `cr_area` is `santa_monica` "matches no provider, ever, silently...
-- an empty shortlist is a legitimate answer and nothing distinguishes the two."
--
-- The detector exists -- `looksLikeUntranslatedSlug` -- and guards the PROVIDER side
-- only, and the justification written beside that guard is "a household record never
-- holds the underscored form, so this one would serve nobody". That clause is
-- load-bearing and nothing enforced it. `convertInquiry` validates `crArea` with
-- `length < 2` and writes it straight in; the translation happens in the form prefill,
-- so a hidden field, a prefill regression or an operator typing the slug all land it.
--
-- A DENY LIST, NOT AN ENUM, and that is the point rather than a compromise. `areas.ts`
-- is explicit that this column must not be an enum -- "a registry that cannot record a
-- household two streets outside its usual patch is worse than one with a tidy
-- vocabulary". Nine machine slugs are refused and every place name a person could type
-- is permitted, "La Cañada" included.
--
-- `other` is deliberately absent: it is both a slug and an ordinary English word an
-- operator might write, which is why `looksLikeUntranslatedSlug` excludes it too.
--
-- NOT VALID, because production holds real rows and may already carry the bug -- which
-- is the reason for the constraint. New writes are refused immediately and the backlog
-- surfaces on the operator's own screen through `v_unvalidated_constraint_violations`,
-- which is the mechanism 0037 built for exactly this. VALIDATE when that queue is clear.
ALTER TABLE households DROP CONSTRAINT IF EXISTS households_cr_area_is_not_a_slug;
ALTER TABLE households
  ADD CONSTRAINT households_cr_area_is_not_a_slug CHECK (
    cr_area NOT IN (
      'century_city', 'beverly_hills', 'westwood', 'brentwood', 'bel_air',
      'holmby_hills', 'santa_monica', 'pacific_palisades', 'malibu'
    )
  ) NOT VALID;

COMMENT ON CONSTRAINT households_cr_area_is_not_a_slug ON households IS
  'The nine machine slugs from AREAS in src/domain/areas.ts, minus ''other'' which is '
  'also a word. Not an enum: any place name a person types is permitted, which is the '
  'point of areas.ts. What is refused is the underscored form, which no operator has '
  'ever typed and which matches no provider, ever, silently.';

-- ---------------------------------------------------------------------------
-- 6. The two money columns on `cases` with no bound, and a case that ends before it
--    starts.
-- ---------------------------------------------------------------------------
--
-- `max_fee_pct` on `fee_schedules` is `CHECK (max_fee_pct > 0)` and is defended by a
-- seven-day posting embargo and immutability after delivery. `cases.fee_pct` -- the
-- figure actually charged -- has no CHECK at all, so the posted maximum constrains no
-- charge. `feeBasisOf()` renders it into `assignment_log.fee_basis`, which is
-- append-only and is the § 1812.529 register, the one place § 1812.529 prohibits false
-- entries by name. A typo becomes a permanent entry disagreeing with the schedule the
-- nurse was handed before their interview.
--
-- The cross-table half -- fee_pct must not exceed the schedule in force on the day the
-- fee attaches -- needs a trigger and is NOT done here, deliberately: it is a rule about
-- which schedule is "in force", that reading already exists for `rate_ranges` in 0026,
-- and it deserves its own migration and its own test rather than a clause in this one.
-- What is here is the range, which is the part that is unambiguous.
ALTER TABLE cases DROP CONSTRAINT IF EXISTS cases_fee_pct_is_a_percentage;
ALTER TABLE cases
  ADD CONSTRAINT cases_fee_pct_is_a_percentage
  CHECK (fee_pct IS NULL OR (fee_pct > 0 AND fee_pct <= 100)) NOT VALID;

ALTER TABLE cases DROP CONSTRAINT IF EXISTS cases_rate_agreed_is_sayable;
ALTER TABLE cases
  ADD CONSTRAINT cases_rate_agreed_is_sayable
  CHECK (rate_agreed IS NULL OR (rate_agreed > 0 AND rate_agreed <= 1000)) NOT VALID;

-- A case cannot end before it began. The constraint exists downstream on the records
-- derived from these dates and not at the source, so a reversed pair is caught late or
-- renders as a negative duration in the capacity measure.
ALTER TABLE cases DROP CONSTRAINT IF EXISTS cases_ends_on_is_not_before_starts_on;
ALTER TABLE cases
  ADD CONSTRAINT cases_ends_on_is_not_before_starts_on
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on) NOT VALID;
