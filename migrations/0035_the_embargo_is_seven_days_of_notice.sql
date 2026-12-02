-- § 1812.527's embargo could be satisfied by backdating, and the comment saying so was
-- already in the schema.
--
-- `fee_schedule_seven_day_embargo` (0004) is
-- `effective_from >= (posted_at AT TIME ZONE 'America/Los_Angeles')::date + 7`, and
-- `posted_at` is caller-supplied. 0014 diagnosed that in those words — "the embargo is
-- seven days of NOTICE, which backdating does not give" — and then implemented a check
-- against FORWARD-dating:
--
--     IF NEW.posted_at > now() + interval '1 minute' THEN
--       RAISE EXCEPTION 'a fee schedule cannot be posted in the future';
--
-- So `posted_at = now() - interval '10 days', effective_from = current_date` satisfies
-- both the constraint and the trigger, and the nurse gets zero days of notice of a
-- change to the maximum fee that may be charged to the household on their work. The
-- diagnosis was right and the fix was aimed the wrong way.
--
-- DERIVED, NOT BOUNDED. A tolerance is another number to get wrong, and there is no
-- legitimate reason for a caller to say when a fee schedule was posted: it was posted
-- when the row was written. `posted_at := now()` in the trigger closes it outright, and
-- then the 0004 CHECK means what it says — `effective_from` must be at least seven days
-- after the moment of posting, in California.
--
-- Overwritten rather than refused, for the reason 0033 gives about `timeline_entries.at`:
-- the column is NOT NULL with no default, so every caller has to send something, and all
-- three of them send `now()`. Refusing a supplied value would mean refusing every insert.
-- A default is added as well, so a caller may stop sending one.

ALTER TABLE fee_schedules ALTER COLUMN posted_at SET DEFAULT now();

CREATE OR REPLACE FUNCTION fee_schedule_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a posted fee schedule is a permanent record and cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    /*
     * The posting moment is the server's. Was: a check that `posted_at` is not in the
     * future, which left the past wide open and was the whole of the embargo's
     * enforcement — see the note at the top of this migration.
     *
     * The 0004 CHECK still does the arithmetic, and now does it against a value nobody
     * chose: `effective_from >= posted_at::date + 7` in California. A schedule
     * effective tomorrow is refused by that constraint rather than by anything here,
     * which is where it belongs.
     */
    NEW.posted_at := now();
    RETURN NEW;
  END IF;

  -- Nothing a nurse was shown may change afterwards. Post a new version instead.
  IF (NEW.version, NEW.max_fee_pct, NEW.payment_terms, NEW.body,
      NEW.posted_at, NEW.effective_from)
     IS DISTINCT FROM
     (OLD.version, OLD.max_fee_pct, OLD.payment_terms, OLD.body,
      OLD.posted_at, OLD.effective_from) THEN
    RAISE EXCEPTION
      'a posted fee schedule is immutable; post a new version with its own notice period';
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

COMMENT ON COLUMN fee_schedules.posted_at IS
  'When the schedule was conspicuously posted, set by fee_schedule_guard to now() and '
  'never accepted from the caller. § 1812.527 is seven days of NOTICE, and a '
  'caller-supplied posting date makes the embargo arithmetic rather than notice.';
