-- R23 — a published testimonial may not show the registry setting price, controlling a
-- schedule, or giving care.
--
-- THE FOUR SENTENCES THIS IS WRITTEN FROM, all live on the WordPress property, all in a
-- client's own voice:
--
--   "securing the best rates"
--   "you can negotiate the rates"
--   "any number of hours and any day"
--   "receiving care from Century City Concierge Nursing"
--
-- In a client's voice these are HARDER to walk back than a marketing claim, because the
-- business published them as a true account of what happened. A nine-factor analysis
-- does not care whose sentence it was.
--
-- WHY A TRIGGER AS WELL AS A FUNCTION. The patterns live in
-- `src/domain/testimonials.ts` for the console's own screen, so an operator pasting a
-- five-star review is told what is wrong before they try to save it. That is the good
-- experience and it is not the enforcement: a second writer, a script, or a future
-- import path would not go through that screen. I18's trigger is here for the same
-- reason one table down.
--
-- TWO IMPLEMENTATIONS OF ONE JUDGEMENT, which this codebase treats as a defect unless
-- something asks both. `tests/testimonials.test.ts` runs the TypeScript patterns and
-- these SQL ones over the same corpus and fails if they disagree — the same arrangement
-- as `chapter_7_applies` / `chapter7Applies` and `required_credentials` / `requiredFor`.
--
-- ONLY THE ERRORS ARE REFUSED HERE. "Any number of hours and any day" is R23c, a
-- warning: it is probably a household describing the flexibility their provider offered,
-- which is true and is the provider's flexibility rather than the registry's. A database
-- that refused it would be deciding a question of tone, and the console shows it to the
-- operator instead.

CREATE OR REPLACE FUNCTION assert_testimonial_describes_a_referral() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  body_text text := lower(coalesce(NEW.body, '') || ' ' || coalesce(NEW.attribution, ''));
BEGIN
  -- R23a — the registry got them a price.
  -- A determiner is allowed between the two words: one of the four sentences the work
  -- order lists is "you can negotiate the rates", which its own sketch of this pattern
  -- did not match. `src/domain/testimonials.ts` carries the reasoning.
  IF body_text ~ '(best|better|lowest|cheapest|negotiate|negotiated|negotiable)[[:space:]]+((the|your|our|their|his|her)[[:space:]]+)?rates?' THEN
    RAISE EXCEPTION
      'R23a: this testimonial says the registry got the household a price. The provider '
      'sets their own rate and it stays negotiable between the household and them — '
      'Civil Code § 1812.5095(b)(3) and UI Code § 687.2(c). Published in a client''s own '
      'voice it is the hardest version of that claim to walk back.';
  END IF;

  -- R23b — the registry gave the care.
  IF body_text ~ 'receiv[[:alpha:]]*[[:space:]]+care[[:space:]]+from[[:space:]]+(century|ccn|the[[:space:]]+registry|them)' THEN
    RAISE EXCEPTION
      'R23b: this testimonial says the care came from the registry. A referral registry '
      'introduces people; the care is given by whoever the household engaged — Civil '
      'Code § 1812.5095(h) and HSC § 1726.';
  END IF;

  -- R23d — somebody was sent, assigned or scheduled.
  IF body_text ~ '(they|she|he|the[[:space:]]+registry|ccn)[[:space:]]+(sent|assigned|scheduled|placed|rostered)' THEN
    RAISE EXCEPTION
      'R23d: this testimonial says somebody was sent, assigned or scheduled. The '
      'registry refers and the household engages — Civil Code § 1812.5095(b)(5) and UI '
      'Code § 687.2(e). "They sent a lovely girl on Tuesday" is work direction in a '
      'client''s own words.';
  END IF;

  RETURN NEW;
END $$;

COMMENT ON FUNCTION assert_testimonial_describes_a_referral() IS
  'R23 — refuses a published testimonial that shows the registry setting price, giving '
  'care, or sending somebody. The same patterns are in src/domain/testimonials.ts for '
  'the console''s screen, and tests/testimonials.test.ts runs both over one corpus.';

DROP TRIGGER IF EXISTS trg_testimonial_describes_a_referral ON testimonials;
CREATE TRIGGER trg_testimonial_describes_a_referral
  BEFORE INSERT OR UPDATE OF body, attribution ON testimonials
  FOR EACH ROW EXECUTE FUNCTION assert_testimonial_describes_a_referral();
