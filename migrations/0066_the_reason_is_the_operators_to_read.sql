-- 0066 — I12's second clause, which 0064 broke while fixing its first.
--
-- INVARIANTS.md states I12 in two halves: "An ineligible provider must not reach the
-- client, and THE REASON MUST NOT REACH THEM EITHER." 0064 closed the first half
-- properly — one predicate answering for the bench trigger, the client view and the
-- household's own insert — and opened the second.
--
-- `provider_referral_refusal(provider, shortlist)` returns the sentence: the nurse's
-- name and which required credential has lapsed. It is SECURITY DEFINER, it has no
-- caller check, and no migration in this schema has ever revoked EXECUTE from PUBLIC —
-- so every role can call it, `ccn_app` with a household claim included. A family holds
-- both arguments it needs: their own shortlist id and the provider ids on their own
-- bench are rendered on the page they are looking at.
--
--   SELECT provider_referral_refusal('<provider>', '<shortlist>');
--   -- I12: Grace Okonkwo cannot be referred: tb_clearance missing or expired
--
-- That is exactly what the household's insert policy was written to withhold. A WITH
-- CHECK refuses with a generic row-level-security message ON PURPOSE, so the family
-- learns they cannot ask rather than learning whose clearance lapsed, and 0064's own
-- test asserts that the refusal names neither the provider nor the credential. The
-- function handed back what the policy withheld, through a different door.
--
-- WHERE IT CAME FROM, because the shape is worth naming. Before 0064 this text lived
-- inside `assert_bench_eligible()`, a TRIGGER function — and Postgres refuses to call a
-- trigger function directly ("trigger functions can only be called as triggers"). So
-- the reason was unreachable by construction, and consolidating it into an ordinary
-- function made it reachable. Extracting a thing into one place is usually how you make
-- it safer; here it moved a sentence from somewhere uncallable into somewhere callable,
-- and nothing in the extraction said so.

-- ---------------------------------------------------------------------------
-- 1. The sentence is the operator's to read.
-- ---------------------------------------------------------------------------
--
-- REVOKE rather than a `current_role_name()` check inside the body, for the reason 0040
-- gives about DELETE: without the privilege the call is refused before the function
-- runs, and a guard inside it is the second opinion. It also keeps ONE implementation —
-- a caller check in the body would have to let the boolean wrapper through, which means
-- a parameter saying "answer me fully", which is the same leak with a flag on it.
--
-- `ccn_console` is the operator's role and the one `publishBench` holds, so the bench
-- trigger still raises the full sentence when a bench is published. The owner is
-- unaffected: it holds every privilege by being the owner, which is how the seed and
-- the test suite reach this.
REVOKE EXECUTE ON FUNCTION provider_referral_refusal(uuid, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION provider_referral_refusal(uuid, uuid) TO ccn_console;

-- ---------------------------------------------------------------------------
-- 2. The boolean stays open, and now has to be SECURITY DEFINER to stay open.
-- ---------------------------------------------------------------------------
--
-- `provider_referable_to_case` returns yes or no and nothing else, which is the same
-- fact `v_shortlist_items_client.appears_available` already shows the household about
-- their own bench. That one must stay callable by `ccn_app`: the view is
-- `security_invoker = true`, so it is evaluated under the household's claim, and the
-- insert policy on `shortlist_requests` calls it too.
--
-- It was `LANGUAGE sql STABLE` with no security clause, so it ran as the caller — and
-- after the REVOKE above a household caller would no longer be able to execute the
-- function it delegates to, which would make the view's column error rather than answer.
-- As SECURITY DEFINER it runs as the owner, which holds EXECUTE, so the boolean survives
-- the revoke and the sentence does not.
--
-- `SET search_path = public` because it is now a definer: without it a caller can shadow
-- a function or operator and have it run with the definer's privileges.
CREATE OR REPLACE FUNCTION provider_referable_to_case(p_provider uuid, p_shortlist uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT provider_referral_refusal(p_provider, p_shortlist) IS NULL $$;

COMMENT ON FUNCTION provider_referral_refusal(uuid, uuid) IS
  'Why this provider may not be referred on this shortlist, or NULL if they may. The '
  'single source for I12. EXECUTE is revoked from PUBLIC and granted to ccn_console '
  'alone, because the text names the nurse and the lapsed credential and I12 says the '
  'reason must not reach the client. Households reach the boolean form instead.';

COMMENT ON FUNCTION provider_referable_to_case(uuid, uuid) IS
  'Whether this provider may be referred on this shortlist. SECURITY DEFINER so that a '
  'household caller — the client view and the shortlist_requests insert policy — can '
  'still get the boolean after EXECUTE on the text form was revoked from PUBLIC.';
