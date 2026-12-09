-- 0064 — I12 held only at the instant of publication.
--
-- I12 reads "excluded from EVERY shortlist. No override exists, for any role." It has one
-- database gate, `trg_bench_eligible`, and that gate fires on `published_shortlist_items`
-- writes. There is no trigger on `providers`, on `credentials` or on `households`. So
-- every precondition the gate checked can be revoked the moment after it passed, and
-- nothing in SQL notices.
--
-- THE SEQUENCE, in three statements that every existing rule permits:
--
--   Monday    the operator publishes a bench; everybody on it is eligible.
--   Tuesday   a Live Scan filed in error is soft-deleted -- `UPDATE credentials SET
--             deleted_at = now()` -- or the household says "not her again" and the
--             operator appends to `blocked_provider_ids`.
--   Wednesday the household opens the bench and asks about her. The insert succeeds.
--
-- The two things that were supposed to catch Wednesday are both weaker than they read.
--
-- `appears_available` on `v_shortlist_items_client` is EXPIRY-ONLY:
--
--     p.status = 'active' AND NOT EXISTS (
--       SELECT 1 FROM credentials c WHERE c.provider_id = p.id
--         AND c.deleted_at IS NULL AND c.expires_on IS NOT NULL
--         AND c.expires_on < (now() AT TIME ZONE 'America/Los_Angeles')::date)
--
-- A soft-deleted required credential produces no row, so `NOT EXISTS` is TRUE and the
-- column says available. So does a required credential that was never filed at all. And
-- `blocked_provider_ids` is absent from the expression entirely.
--
-- And `shortlist_requests_household_insert` (0013) checks bench MEMBERSHIP rather than
-- eligibility -- `EXISTS (SELECT 1 FROM published_shortlist_items i WHERE ...)`. 0013's
-- own header says that clause is there so a household cannot "put a provider who was
-- never screened for their case -- one marked do_not_refer, or on their own blocked
-- list -- into the operator's pending queue, which screen() does not re-run." That
-- sentence is true of the publication instant and of nothing afterwards.
--
-- It has already happened once in this codebase, in the other portal. `lib/portal.ts`
-- records it: `lib/schedule.ts` "read `cases.primary_provider_id` and
-- `alternate_provider_ids`, looked the names up, and `/portal/schedule` printed them ...
-- named a provider whose required credential expired the day before."
--
-- SO THE RULE IS: EVERY SURFACE ANSWERS ONE PREDICATE. Not three approximations of it,
-- which is what there were -- a five-branch trigger, a two-clause boolean on a view, and
-- a membership test in a policy -- each correct about a different subset.

-- ---------------------------------------------------------------------------
-- 1. The predicate, as a refusal rather than a boolean.
-- ---------------------------------------------------------------------------
--
-- RETURNS text: NULL when the provider may be referred, and otherwise the sentence
-- saying why not. One implementation, and the trigger's message comes out of it rather
-- than being written beside it -- which is how the five reasons and the view's two got
-- out of step in the first place.
--
-- SECURITY DEFINER IS LOAD-BEARING HERE AND WOULD FAIL OPEN WITHOUT IT.
-- `lapsed_required_credentials()` is a plain invoker-rights function. Evaluated inside a
-- `security_invoker = true` view under a household's claim, it reads ZERO rows from
-- `credentials` -- the household has no policy granting it any -- and returns
-- `ARRAY[]::credential_type[]`, which this function would read as "nothing lapsed", which
-- is "eligible". The most restrictive caller would get the most permissive answer.
-- 0059's `partner_availability()` is the same pattern for the same reason.
--
-- IT TAKES THE SHORTLIST, NOT THE CASE, because all three callers hold a shortlist id
-- and none of them holds a case id: the trigger has `NEW.shortlist_id`, the view has
-- `i.shortlist_id`, and the policy has `shortlist_requests.shortlist_id`. Resolving the
-- case in one place rather than three is the same argument as the rest of this file.
CREATE OR REPLACE FUNCTION provider_referral_refusal(p_provider uuid, p_shortlist uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  prov    record;
  kase    uuid;
  blocked uuid[];
  lapsed  credential_type[];
BEGIN
  SELECT p.full_name, p.type, p.status, p.transports, p.deleted_at
    INTO prov
    FROM providers p WHERE p.id = p_provider;

  -- Fails closed. Under SECURITY DEFINER an invisible row is no longer possible, so this
  -- now means the row genuinely is not there -- which the foreign key on either caller
  -- should prevent, and which is still not a reason to answer "referable".
  IF prov IS NULL THEN
    RETURN format('no provider %s is on the registry', p_provider);
  END IF;

  IF prov.deleted_at IS NOT NULL THEN
    RETURN format(
      'I12: %s has been removed from the registry and cannot be referred', prov.full_name);
  END IF;

  IF prov.status <> 'active' THEN
    RETURN format(
      'I12: %s is marked %s and cannot be referred to a household',
      prov.full_name, prov.status);
  END IF;

  SELECT s.case_id INTO kase
    FROM published_shortlists s WHERE s.id = p_shortlist;
  IF kase IS NULL THEN
    RETURN format('no shortlist %s exists', p_shortlist);
  END IF;

  SELECT h.blocked_provider_ids INTO blocked
    FROM cases c JOIN households h ON h.id = c.household_id
   WHERE c.id = kase;
  IF blocked IS NULL THEN
    RETURN format('shortlist %s is on a case with no household', p_shortlist);
  END IF;

  IF p_provider = ANY(blocked) THEN
    RETURN format(
      'I12: this household has asked not to be referred %s', prov.full_name);
  END IF;

  lapsed := lapsed_required_credentials(p_provider);
  IF array_length(lapsed, 1) > 0 THEN
    RETURN format(
      'I12: %s cannot be referred: %s missing or expired',
      prov.full_name, array_to_string(lapsed, ', '));
  END IF;

  RETURN NULL;
END $$;

COMMENT ON FUNCTION provider_referral_refusal(uuid, uuid) IS
  'Why this provider may not be referred on this shortlist, or NULL if they may. The '
  'single source for I12: trg_bench_eligible raises it, v_shortlist_items_client reports '
  'it, and shortlist_requests_household_insert refuses on it. SECURITY DEFINER because '
  'lapsed_required_credentials() is invoker-rights and would read zero credential rows '
  'under a household claim, answering "eligible" for the most restricted caller.';

/** The same question as a predicate, for the two callers that want a boolean. */
CREATE OR REPLACE FUNCTION provider_referable_to_case(p_provider uuid, p_shortlist uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$ SELECT provider_referral_refusal(p_provider, p_shortlist) IS NULL $$;

-- ---------------------------------------------------------------------------
-- 2. The bench gate now raises what the predicate says.
-- ---------------------------------------------------------------------------
--
-- The five branches and their wording are unchanged; they have moved into the function
-- above and this reads them back. A sixth reason added there is enforced on all three
-- surfaces by having been written once.
CREATE OR REPLACE FUNCTION assert_bench_eligible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE refusal text;
BEGIN
  refusal := provider_referral_refusal(NEW.provider_id, NEW.shortlist_id);
  IF refusal IS NOT NULL THEN
    RAISE EXCEPTION '%', refusal;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 3. The household's own insert is checked against the same predicate.
-- ---------------------------------------------------------------------------
--
-- IN THE POLICY, NOT A TRIGGER, and that is a constraint rather than a preference. 0002
-- says of this table: "No trigger, job or route may create a `referrals` row from it ...
-- There is deliberately no trigger on this table -- a trigger is exactly the mechanism
-- this rule forbids." A validating trigger creates nothing and would not breach I3, but
-- the invariant as written is about the ABSENCE of triggers here, and a reader finding
-- one would reasonably conclude the rule had been relaxed. A WITH CHECK cannot create a
-- row by construction, so this keeps I3 literally true and answers the same question.
--
-- The membership clause stays. It is not redundant: it says the provider was on the
-- bench this household was shown, which is a different fact from their being referable
-- now, and dropping it would let a household ask about somebody they were never offered.
DROP POLICY IF EXISTS shortlist_requests_household_insert ON shortlist_requests;

CREATE POLICY shortlist_requests_household_insert ON shortlist_requests
  FOR INSERT WITH CHECK (
    current_role_name() = 'household'
    AND requested_by = current_user_id()
    AND status = 'pending'
    AND referral_id IS NULL
    AND household_owns_shortlist(shortlist_requests.shortlist_id)
    -- You may only ask about somebody we put in front of you.
    AND EXISTS (
      SELECT 1 FROM published_shortlist_items i
       WHERE i.shortlist_id = shortlist_requests.shortlist_id
         AND i.provider_id = shortlist_requests.provider_id)
    -- And only while they may still be referred, which the clause above does not say.
    AND provider_referable_to_case(
      shortlist_requests.provider_id, shortlist_requests.shortlist_id)
  );

-- ---------------------------------------------------------------------------
-- 4. The view's advisory column becomes the same answer.
-- ---------------------------------------------------------------------------
--
-- It was described as "still advisory ... the weakest of three rather than the only one",
-- and that was fair for what it checked. The problem is that it was the weakest in a way
-- no reader could see from the call site: a soft-deleted or never-filed required
-- credential and a household's own blocked list all read as available.
--
-- Now it fails safe for the whole matrix instead of for expiry alone, so `SELECT *` from
-- this view is a correct read rather than a nearly-correct one.
--
-- Dropped and recreated because the expression changes; the two policies that matter are
-- on the underlying tables.
DROP VIEW v_shortlist_items_client;

CREATE VIEW v_shortlist_items_client
WITH (security_invoker = true) AS
SELECT i.*, p.full_name, p.type, p.rate_hourly, p.specialties, p.languages,
       p.photo_url, p.photo_consent_on, p.restrictions,
       p.transports, p.status,
       provider_referable_to_case(p.id, i.shortlist_id) AS appears_available
FROM published_shortlist_items i
JOIN providers p ON p.id = i.provider_id
WHERE p.deleted_at IS NULL;

-- GRANTS, BECAUSE A RECREATED VIEW HAS NONE. This is the whole subject of 0049: "GRANT
-- is not part of a view's definition", so a DROP and CREATE silently takes the view away
-- from every role that could read it, and the deployment does not notice while the
-- connecting role still owns it. 0030 dropped and recreated this same view and got away
-- with it for the same reason. `tests/consoleRole.test.ts` caught this one on the first
-- run, which is 0049 working.
GRANT SELECT ON TABLE v_shortlist_items_client TO ccn_app;
GRANT SELECT ON TABLE v_shortlist_items_client TO ccn_console;
