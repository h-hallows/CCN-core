-- I13 — a publicly rendered review attaches to the registry, never to a provider.
--
-- THE INVARIANT. No public review may name, identify or be attributable to an individual
-- provider, and no provider's record may aggregate public review data.
--
-- WHY IT IS A STATUTORY INVARIANT AND NOT A STYLE RULE. A public review naming a nurse
-- implies the registry employs and supervises her: it is the registry publishing an
-- account of her work as its own service quality, which is § 1812.5095(b)(1) and (b)(6)
-- and reads to a nine-factor analysis as control. It also defeats I7 through a side
-- door. I7 says feedback informs referral decisions only and never provider discipline,
-- and it governs the INTERNAL path — `referral_feedback`, which is immutable and has no
-- aggregate. A five-star review page saying "Anthony was wonderful" is the same
-- information on the public path, where it becomes a rating whether anybody built one or
-- not. Without I13, I7 holds in the console and falls over on the website.
--
-- The live WordPress property publishes "Caregiver Anthony" by name. That is the case
-- this invariant is written from.
--
-- WHY THIS USES `testimonials` RATHER THAN A NEW `reviews` TABLE. Work order 04 T57
-- specifies a new table with `subject` constant 'registry' and no `provider_id`. This
-- schema already has that table under another name: `testimonials` (migration 0002) is
-- household-scoped, carries a consent id, and has never had a provider column — its own
-- comment says "never attributed to a named provider". Adding `reviews` beside it would
-- create two public-praise tables with one invariant between them, and the next person
-- to publish a review would pick whichever they found first. So the invariant is
-- enforced where the rows already are, and the deviation from the work order is recorded
-- here rather than discovered later.
--
-- WHAT THE TRIGGER CATCHES, AND WHAT IT DOES NOT. It refuses a body or an attribution
-- containing a word within one edit of a referred provider's first name. That is
-- deliberately conservative: it catches somebody pasting a genuine five-star review that
-- happens to name the caregiver, which is the ordinary case and the one that reaches
-- publication. It does not catch "the lady who comes on Tuesdays", and nothing in a
-- database can. The gate for that is a human, and I13 is what tells them what to look
-- for.

-- ---------------------------------------------------------------------------
-- Edit distance of one, hand-rolled.
-- ---------------------------------------------------------------------------
/*
 * `fuzzystrmatch` ships `levenshtein()` and is not available on the embedded PGlite the
 * test suite runs against, so the schema would behave differently in the two places —
 * which for an invariant is worse than a few lines of plpgsql. Bounded at one edit,
 * which is all the rule needs: the cheap length check short-circuits almost every
 * comparison before any character work happens.
 */
CREATE OR REPLACE FUNCTION within_one_edit(a text, b text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  la int := length(a);
  lb int := length(b);
  i int := 1;
  j int := 1;
  seen_difference boolean := false;
BEGIN
  IF abs(la - lb) > 1 THEN RETURN false; END IF;
  IF a = b THEN RETURN true; END IF;

  WHILE i <= la AND j <= lb LOOP
    IF substr(a, i, 1) = substr(b, j, 1) THEN
      i := i + 1;
      j := j + 1;
    ELSE
      IF seen_difference THEN RETURN false; END IF;
      seen_difference := true;
      IF la = lb THEN
        i := i + 1; j := j + 1;          -- a substitution
      ELSIF la > lb THEN
        i := i + 1;                      -- a deletion from a
      ELSE
        j := j + 1;                      -- an insertion into a
      END IF;
    END IF;
  END LOOP;
  RETURN true;
END $$;

COMMENT ON FUNCTION within_one_edit(text, text) IS
  'True when two strings are at most one insertion, deletion or substitution apart. '
  'Hand-rolled because fuzzystrmatch is absent on the embedded engine the suite uses, '
  'and an invariant that behaves differently in test and production is not one.';

-- ---------------------------------------------------------------------------
-- I13's gate.
-- ---------------------------------------------------------------------------
/*
 * SECURITY DEFINER with a pinned search_path: the trigger has to read every referred
 * provider's name to do its job, and the role publishing a testimonial cannot
 * necessarily see the roster. An unreadable row is an absent row to a predicate, and an
 * absent row here means the gate passes a review it should have refused.
 */
CREATE OR REPLACE FUNCTION assert_review_names_no_provider() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  named text;
BEGIN
  SELECT p.full_name INTO named
    FROM providers p
    CROSS JOIN LATERAL (
      SELECT lower(split_part(p.full_name, ' ', 1)) AS first_name
    ) n
    CROSS JOIN LATERAL regexp_split_to_table(
      lower(coalesce(NEW.body, '') || ' ' || coalesce(NEW.attribution, '')),
      '[^a-z]+'
    ) AS word
   WHERE p.deleted_at IS NULL
     /*
      * Four characters, which is the conservative half of this rule. Short first names
      * collide with ordinary words within one edit — "Ann" and "and", "Ida" and "idea" —
      * and a gate that refuses a review for containing the word "and" is a gate somebody
      * disables. The names it therefore misses are a human's job, and I13 is what tells
      * them to look.
      */
     AND length(n.first_name) >= 4
     AND length(word) >= 4
     AND within_one_edit(word, n.first_name)
   LIMIT 1;

  IF named IS NOT NULL THEN
    RAISE EXCEPTION
      'I13: a published review may not name a provider, and this one names % — a public '
      'review naming a nurse says the registry employs and supervises her, which is '
      'Civil Code § 1812.5095(b)(1) and (b)(6). Attribute it to the registry and remove '
      'the name.', named;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_review_names_no_provider ON testimonials;
CREATE TRIGGER trg_review_names_no_provider
  BEFORE INSERT OR UPDATE OF body, attribution ON testimonials
  FOR EACH ROW EXECUTE FUNCTION assert_review_names_no_provider();

/*
 * And the structural half, which is the half that cannot be worked around: there is no
 * column on this table that could point at a provider, and nothing may add one without
 * meeting this constraint. A NOT VALID check would be meaningless here — the point is
 * the absence of a column, which `tests/invariants.test.ts` asserts against
 * `information_schema` rather than against a constraint.
 */
COMMENT ON TABLE testimonials IS
  'Public praise, attached to the registry and to a household that consented. I13: no '
  'column here identifies a provider, no review may name one, and nothing aggregates '
  'this table onto a provider record. The internal path is referral_feedback (I7); the '
  'two tables have no join between them and must not acquire one.';
