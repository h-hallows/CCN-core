-- TRUNCATE emptied the § 1812.529 register and the audit log, and nothing raised.
--
-- All eleven `deny_mutation()` triggers are `FOR EACH ROW`. TRUNCATE fires no row-level
-- trigger — it is a DDL-ish operation that unlinks the heap rather than deleting rows,
-- so the statement that removes every row is the one statement the append-only guards
-- never see. NEXT.md:66-110 recorded the verification: `BEGIN; TRUNCATE audit_log;`
-- removed 928 rows and raised nothing.
--
-- The tables this reaches include `assignment_log`, which is the § 1812.529 permanent
-- record, and `audit_log`, which is the only account of who read what. The console tells
-- the operator, in those words, that "nothing here is deleted, and nothing can be" — a
-- claim the schema did not support, on the screen whose whole purpose is to be the
-- record.
--
-- `BEFORE TRUNCATE ... FOR EACH STATEMENT` is the one form that catches it, and
-- `deny_mutation()` already says the right thing: TG_OP is 'TRUNCATE' and the message
-- reads "append-only: TRUNCATE on audit_log is not permitted".
--
-- A note on what this does NOT claim. An owner can still `ALTER TABLE ... DISABLE
-- TRIGGER` or drop the table; a privileged connection can do anything. These guards are
-- not a defence against the database owner and never were — they are a defence against
-- the ordinary mistake, the migration written in a hurry, the cleanup script, the
-- `TRUNCATE ... CASCADE` aimed at something else. That is the threat they can address,
-- and TRUNCATE was the largest hole left in it.

DO $$
DECLARE t text;
BEGIN
  -- TWELVE, not eleven. The eleven `deny_mutation()` triggers are the ones that are
  -- easy to count by grepping for the function name, and `fee_schedules` carries
  -- `fee_schedule_guard` instead, which raises on DELETE in its own words: "a posted
  -- fee schedule is a permanent record and cannot be deleted". It is the § 1812.527
  -- and § 1812.528 record of what this registry published and from when, and it had
  -- the same hole. So do `disclosures`, `documents`, `referral_feedback` and
  -- `advertising_log`, each of which uses a bespoke guard rather than deny_mutation.
  --
  -- The rule, rather than the list: a table whose DELETE is refused must refuse
  -- TRUNCATE. tests/invariants.test.ts reads the catalogue for every table with a
  -- row-level BEFORE DELETE trigger and fails if any of them lacks a statement-level
  -- guard, so the thirteenth is caught by a test rather than by whoever truncates it.
  FOREACH t IN ARRAY ARRAY[
    'timeline_entries', 'referrals', 'disclosures', 'credential_events', 'audit_log',
    'metric_events', 'assignment_log', 'referral_feedback', 'documents', 'rate_ranges',
    'advertising_log', 'fee_schedules'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I '
      'FOR EACH STATEMENT EXECUTE FUNCTION deny_mutation()',
      'trg_' || t || '_no_truncate', t);
  END LOOP;
END $$;
