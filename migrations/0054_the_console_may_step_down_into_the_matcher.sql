-- The console becomes a member of `ccn_match`, and a rule changes shape.
--
-- THE DECISION, AND WHO MADE IT. Migration 0052 created `ccn_match` and left the one
-- line that makes it usable commented out, because granting it conflicts with an
-- invariant: `tests/consoleRole.test.ts` asserted that `ccn_console` is a member of NO
-- role. The operator was asked and said to allow it, on 7 December 2026. This migration
-- is that line, and the test is now a subset rule rather than an empty-set rule.
--
-- WHY THE EMPTY SET WAS THE RIGHT ANSWER FIRST. A membership is not inheritance of
-- attributes — it is a `SET ROLE` away from them. `GRANT postgres TO ccn_console` would
-- not give the console `rolbypassrls`; it would let the console acquire it in one
-- statement from inside the application's own connection, and every other assertion in
-- that file would still pass. The empty set needs no judgement about any particular
-- role, which is exactly what makes it a good rule.
--
-- WHY THE SUBSET IS THE RIGHT ANSWER NOW. Direction matters, and it is checkable.
-- `ccn_match` has no attributes, cannot log in, holds SELECT on five tables, holds no
-- write privilege anywhere, and holds no privilege `ccn_console` does not already hold.
-- Dropping into it is strictly a step DOWN. The refined rule asks the catalogue for
-- exactly those properties rather than trusting the role's name, so a second membership
-- in something stronger still fails.
--
-- WHAT IT BUYS. The shortlist computation runs as a role that cannot read `consents`.
-- "Does marketing consent affect matching" stops being a promise and becomes a fact a
-- reviewer can check: conditioning referrals on agreeing to appear in the registry's
-- advertising is a control indicium under § 1812.5095(b), the policy answer to it is
-- unprovable, and this is the provable one. The claim `consent.marketing-is-free` comes
-- off withheld in the same release.
--
-- WHAT IT STILL DOES NOT BUY, said plainly. A code path inside the console could
-- `RESET ROLE` and read the table — the boundary holds against a query that forgets, a
-- join somebody adds and a screen that reaches for a column because it is there, and
-- not against a query written to defeat it. I16 is this repository's standing lesson
-- about believing a control is stronger than it is.

DO $$ BEGIN
  GRANT ccn_match TO ccn_console;
EXCEPTION WHEN OTHERS THEN
  -- A deployment whose `ccn_console` does not exist yet is a deployment where this is a
  -- no-op rather than a failure; 0040 creates the role and says the same thing.
  RAISE NOTICE 'could not grant ccn_match to ccn_console: %', SQLERRM;
END $$;

COMMENT ON ROLE ccn_match IS
  'The role the shortlist computation runs as. SELECT on five tables, no writes, and no '
  'access to consents, testimonials or referral_feedback — so "does marketing consent '
  'affect matching" has an answer in the catalogue rather than in a promise. '
  'ccn_console is a member of it (0054): strictly a step down, and the only membership '
  'the console has.';
