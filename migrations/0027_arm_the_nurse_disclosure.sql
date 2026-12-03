-- The § 1812.533(b)(4) gate has never once fired.
--
-- `disclosures.nurse_disclosure_required` was added by 0004 as NOT NULL DEFAULT false.
-- Nothing in this system has ever set it. `assert_nurse_disclosure` (0013) refuses a
-- case going `active` while any disclosure on it is required-and-undelivered, and that
-- trigger is correct, tested, and unreachable: the only INSERT INTO disclosures in the
-- product (REG lib/domain/referral.ts) names six columns and this is not one of them,
-- and 0018 turned `disclosure_guard` into an allow-list of six delivery fields, so the
-- flag cannot be set afterwards either. INSERT was the only chance, and INSERT never
-- took it.
--
-- So every nursing case in the system could reach `active` with the residence
-- disclosure that must precede care never delivered. The gate was shaped right and
-- wired to nothing — the same failure as the two empty registers, and the reason this
-- migration derives the flag instead of adding it to the insert's column list. A flag
-- the caller sets is a flag the next caller forgets.
--
-- WHOSE TYPE DECIDES. Chapter 7 is a nurses' registry statute: the obligation attaches
-- to the person referred, not to the word the case was filed under. An RN referred for
-- overnight newborn care is an RN. 0029 widens this predicate to include the skilled
-- care types as well, so that a case whose provider is not yet known is still gated;
-- this migration establishes the provider half, which is the half that was missing.
--
-- At INSERT time the referral does not exist yet — I3 makes the disclosure the
-- precondition for the referral, not the other way round — so the disclosure has to
-- carry the provider it was given about. That is `for_provider_id`, added here. It is
-- also what T02 needs in order to check that a referral's disclosure is about the same
-- provider as the referral.

-- ---------------------------------------------------------------------------
-- The provider the disclosure was given about.
-- ---------------------------------------------------------------------------

ALTER TABLE disclosures
  ADD COLUMN for_provider_id uuid REFERENCES providers(id);

COMMENT ON COLUMN disclosures.for_provider_id IS
  'The provider the household was told about. Set at insert, immutable thereafter, and '
  'the input to nurse_disclosure_required. A disclosure is about a named person: '
  '§ 1812.533(b)(4) is a statement about who is coming into the house.';

CREATE INDEX disclosures_for_provider_idx ON disclosures (for_provider_id);

-- The rows that predate the column. `timeline_entries.provider_id` on the entry the
-- disclosure cites is where the operator's stated provider has been living all along —
-- the seed writes it, and so does referral.ts. Where even that is absent the row cannot
-- be repaired, and is left for the NOT VALID check below to report rather than guessed
-- at.
--
-- THE GUARD HAS TO STAND DOWN, AND THIS MIGRATION LEARNED THAT TWICE. `disclosure_guard`
-- (0018) is an allow-list of six delivery fields: `for_provider_id` is not one, so this
-- statement is refused outright on any database that has disclosure rows. The backfill
-- 75 lines below this one brackets itself correctly and this one did not — which is
-- exactly the kind of difference nothing notices, because on an EMPTY database the
-- statement updates no rows and a row-level BEFORE UPDATE trigger never fires. PGlite is
-- fresh every run, CI's Postgres service is fresh every run, and the Supabase database
-- was fresh when the migration was applied to it. The failure needed a database with
-- history, and the only one with any is the Docker development instance.
--
-- So this would have broken a replay onto a populated database — a restore from backup,
-- or a migration applied a week later than the rest. `tests/migrationBackfills.test.ts`
-- reads the guarded tables out of `pg_trigger` and refuses the next one of these.
ALTER TABLE disclosures DISABLE TRIGGER trg_disclosure_guard;

UPDATE disclosures d
   SET for_provider_id = t.provider_id
  FROM timeline_entries t
 WHERE t.id = d.timeline_id
   AND t.provider_id IS NOT NULL
   AND d.for_provider_id IS NULL;

ALTER TABLE disclosures ENABLE TRIGGER trg_disclosure_guard;

-- NOT VALID, for the reason 0021 and 0026 give: this constrains what may be written
-- from here on. A pre-existing row with no recoverable provider is drift to be read off
-- the register, not something to invent a provider for.
ALTER TABLE disclosures
  ADD CONSTRAINT disclosures_name_their_provider
    CHECK (for_provider_id IS NOT NULL) NOT VALID;

-- ---------------------------------------------------------------------------
-- The flag is derived, never supplied.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION derive_nurse_disclosure_required() RETURNS trigger AS $$
DECLARE needs boolean;
BEGIN
  IF NEW.for_provider_id IS NULL THEN
    RAISE EXCEPTION
      'a disclosure must name the provider it was given about before the nurses'' '
      'registry requirement can be derived';
  END IF;

  -- Chapter 7 applies by the referred provider's type, not by the care type the case
  -- was filed under. 0029 adds the skilled-care half of the same predicate.
  SELECT p.type IN ('RN', 'LVN') INTO needs
    FROM providers p WHERE p.id = NEW.for_provider_id;

  -- No row visible. The foreign key guarantees the provider exists, so this is RLS:
  -- the connection inserting the disclosure cannot read the provider it names. A
  -- derivation that cannot see its input must refuse, not guess — EXISTS would have
  -- returned false here and handed back an unarmed disclosure, which is the fail-open
  -- shape 0013 removed from assert_nurse_disclosure and assert_physician_for_skilled.
  IF needs IS NULL THEN
    RAISE EXCEPTION
      'disclosure names provider %, which this connection cannot read: the nurses'' '
      'registry requirement cannot be derived', NEW.for_provider_id;
  END IF;

  NEW.nurse_disclosure_required := needs;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_derive_nurse_disclosure
  BEFORE INSERT ON disclosures
  FOR EACH ROW EXECUTE FUNCTION derive_nurse_disclosure_required();

-- `for_provider_id` needs no addition to `disclosure_guard`: 0018 inverted that guard
-- into an allow-list, so a column added by a later migration is immutable until it is
-- named in `settable` on purpose. This one is not, and must not be — a disclosure whose
-- subject can be rewritten afterwards is not a record of what the household was told.
-- `nurse_disclosure_required` was already outside the allow-list, which is why INSERT
-- was the only chance to set it and why this trigger exists.

-- ---------------------------------------------------------------------------
-- The rows that predate the trigger.
-- ---------------------------------------------------------------------------
--
-- Backfilling the flag means an UPDATE to a column the guard holds immutable, which is
-- correct of the guard and wrong for this one statement. Disabled around the backfill
-- rather than relaxed: a guard with an exception written into it has the exception
-- forever, and this is the one transaction in the table's life that is allowed to
-- restate the derivation.
--
-- The delivery dates are not touched. A row armed here whose disclosure already went
-- out by phone, unrecorded, will block its case until an operator records the delivery —
-- which is the right outcome. The alternative is the migration asserting a delivery it
-- has no evidence of.

ALTER TABLE disclosures DISABLE TRIGGER trg_disclosure_guard;

UPDATE disclosures d
   SET nurse_disclosure_required = true
  FROM providers p
 WHERE p.id = d.for_provider_id
   AND p.type IN ('RN', 'LVN')
   AND d.nurse_disclosure_required IS NOT TRUE;

ALTER TABLE disclosures ENABLE TRIGGER trg_disclosure_guard;
