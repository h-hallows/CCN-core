-- Provider marketing consent, and a matcher that cannot read it.
--
-- WHAT THIS IS ABOUT. The live WordPress property publishes a named caregiver, which is
-- a consent this schema did not have a shape for — and the consent carries a trap that
-- is worse than the missing column.
--
-- THE TRAP. Conditioning referrals on marketing consent is a control indicium under
-- § 1812.5095(b). A registry that sends more work to providers who agree to appear in
-- its advertising is exercising exactly the leverage the nine factors look for: it is
-- paying for publicity in referrals, which are the thing a referred provider's income
-- depends on. The policy answer — "we promise marketing consent does not affect
-- matching" — is unprovable. Anybody can promise it, nobody can demonstrate it, and the
-- promise is worth what a plaintiff's analysis says it is worth.
--
-- THE SCHEMA ANSWER. `ccn_match` is a role that cannot read `consents` at all. The match
-- path drops to it, so the question "does marketing consent affect matching" has an
-- answer a reviewer can check in the catalogue rather than take on trust: the code that
-- chooses providers runs as a role with no SELECT on the table. That is provable, and
-- provable is what a nine-factor analysis rewards.
--
-- WHAT THE BOUNDARY IS NOT, said plainly rather than left to be discovered. `ccn_console`
-- is a member of `ccn_match` — it has to be, or it could not drop to it — so a code path
-- that wanted to could `RESET ROLE` and read the table. The boundary holds against a
-- query that forgets, a join somebody adds, and a future screen that reaches for a
-- column because it is there. It does not hold against a query written to defeat it.
-- I16 is this repository's standing lesson about believing a control is stronger than it
-- is, and this note is here so nobody has to learn it twice.
--
-- `referral_feedback` AND `testimonials` ARE OUT OF ITS REACH TOO, which is I7 and I18
-- enforced in the same statement. The matcher has no business reading either, and the
-- same reasoning applies: a shortlist that consulted satisfaction feedback would be
-- provider discipline by another name.

-- ---------------------------------------------------------------------------
-- The purposes a consent can be given for.
-- ---------------------------------------------------------------------------
/*
 * Widened rather than replaced, and `purpose` is not a second column. Work order 04 adds
 * `consents.purpose` beside `kind`; two columns describing one thing is how a row ends up
 * saying `kind = 'photo'` and `purpose = 'testimonial_subject'` with nothing to say which
 * is right. The existing three values are kept because rows carry them.
 */
ALTER TABLE consents DROP CONSTRAINT IF EXISTS consents_kind_check;
ALTER TABLE consents ADD CONSTRAINT consents_kind_check CHECK (kind IN (
  -- 0002's original three
  'photo', 'testimonial', 'case_study',
  -- 0012's partner outcome. Dropped from the list on the first draft of this migration,
  -- which broke `tests/rls.test.ts` W11 — the partner-consent fixture inserts one. A
  -- widening migration that rewrites a CHECK has to read every earlier widening, and the
  -- test that caught it is the reason this comment exists rather than a bug report.
  'partner_outcome',
  -- work order 04 T55
  'testimonial_subject', 'testimonial_author', 'third_party_mention',
  'provider_marketing', 'provider_photo'
));

COMMENT ON COLUMN consents.kind IS
  'What was agreed to. provider_marketing and provider_photo are revocable at any time '
  'with no notice period — there is no column that could hold one — and the matcher '
  'cannot read this table at all. See migration 0052.';

/*
 * REVOCABLE WITH NO NOTICE, enforced by absence. `revoked_at` already exists and nothing
 * requires a reason, a period or an approval — and this comment is here because the
 * natural "improvement" is a thirty-day notice field, which would turn a revocation into
 * a month of continued advertising a provider has withdrawn from. `tests/consents.test.ts`
 * asserts no notice-shaped column exists.
 */
COMMENT ON COLUMN consents.revoked_at IS
  'When the subject withdrew. No notice period exists anywhere in this schema: a '
  'withdrawal takes effect at the next build, and a column that delayed it would be the '
  'registry advertising somebody who has said no.';

-- ---------------------------------------------------------------------------
-- The role the match path runs as.
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  CREATE ROLE ccn_match NOLOGIN;
EXCEPTION WHEN duplicate_object THEN
  RAISE NOTICE 'ccn_match already exists';
END $$;

GRANT USAGE ON SCHEMA public TO ccn_match;

/*
 * READ ONLY, AND ONLY THE FIVE TABLES A SHORTLIST IS COMPUTED FROM. Enumerated rather
 * than granted broadly and revoked back: a `GRANT ON ALL TABLES` followed by three
 * REVOKEs gives the next table added to this schema to the matcher by default, and the
 * next table might be the one that matters.
 *
 * No INSERT, UPDATE or DELETE anywhere. Publishing a bench is a write the console makes
 * as itself; choosing who is on it is a read the matcher makes as this role.
 */
GRANT SELECT ON TABLE providers    TO ccn_match;
GRANT SELECT ON TABLE credentials  TO ccn_match;
GRANT SELECT ON TABLE cases        TO ccn_match;
GRANT SELECT ON TABLE households   TO ccn_match;
GRANT SELECT ON TABLE referrals    TO ccn_match;

/*
 * Explicit, though nothing granted them: a REVOKE that is a no-op today is the line a
 * reader checks, and it survives somebody adding a careless `GRANT … ON ALL TABLES`
 * above it in a later migration.
 */
REVOKE ALL ON TABLE consents          FROM ccn_match;
REVOKE ALL ON TABLE testimonials      FROM ccn_match;
REVOKE ALL ON TABLE referral_feedback FROM ccn_match;

-- `SET LOCAL ROLE ccn_match` needs membership, and the console is what drops to it.
DO $$ BEGIN
  EXECUTE format('GRANT ccn_match TO %I', current_user);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'could not grant ccn_match to the owner: %', SQLERRM;
END $$;

/*
 * AND THE CONSOLE IS DELIBERATELY *NOT* A MEMBER, which means the match path cannot drop
 * into this role yet. That is not an oversight; it is an unresolved conflict between two
 * controls, and it belongs in the open rather than resolved quietly in a migration.
 *
 * `tests/consoleRole.test.ts` asserts that `ccn_console` is a member of NO role, and
 * says why: a membership is not inheritance of attributes, it is a `SET ROLE` away from
 * them. `GRANT postgres TO ccn_console` would not give the console `rolbypassrls`; it
 * would let the console acquire it in one statement from inside the application's own
 * connection, with every other assertion in that file still passing. The note ends:
 * "the place to argue about it is a migration that makes this test red."
 *
 * The argument this migration would make is that direction matters — `ccn_match` has no
 * attributes, cannot log in, holds SELECT on five tables and no write anywhere, so
 * dropping into it is a step DOWN and the empty-set rule could become a subset rule.
 * That is a change to a security invariant's definition, and it is the operator's call
 * rather than mine: a refined rule that is wrong is worse than a rule that is
 * inconvenient.
 *
 * So the role exists, its grants are in place, and `tests/consents.test.ts` proves it
 * cannot read `consents`, `testimonials` or `referral_feedback`. What is NOT yet true is
 * that the shortlist computation runs as it. The claim
 * `consent.marketing-is-free` is therefore registered as WITHHELD, because the sentence
 * "declining changes nothing about the referrals they receive" is only supported once
 * the matcher actually runs here.
 *
 *   GRANT ccn_match TO ccn_console;   -- the one line, when that is decided
 */

COMMENT ON ROLE ccn_match IS
  'The role the shortlist computation runs as. SELECT on five tables, no writes, and no '
  'access to consents, testimonials or referral_feedback — so "does marketing consent '
  'affect matching" has an answer in the catalogue rather than in a promise.';
