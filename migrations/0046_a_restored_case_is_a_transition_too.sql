-- Two guards written four days ago are walked around by three ordinary UPDATEs each, and
-- the shape of the hole is the same both times: the guard asks a question about LIVE rows
-- and nothing re-asks it at the moment a row becomes live again.
--
-- WHAT WAS EXECUTED against a seeded database, not reasoned about:
--
--   UPDATE households SET physician_name = NULL WHERE id = $h;  -- refused by 0044, right
--   UPDATE cases SET deleted_at = now() WHERE id = $c;          -- accepted
--   UPDATE households SET physician_name = NULL WHERE id = $h;  -- accepted
--   UPDATE cases SET deleted_at = NULL WHERE id = $c;           -- accepted
--   => a 'referred' / 'post_surgical' case, not deleted, physician_name NULL
--
-- which is § 1812.524(a) broken and is what 0044's own header calls "a nurse in somebody's
-- house and no order behind her". The reparent variant does the same thing by moving the
-- case to another household and back. `trg_physician_skilled` could never catch either,
-- because restoring a case and moving a case are neither a status transition nor a care
-- transition, and those are the only two it tests for.
--
-- The one-sender invariant (0043) has the identical hole through `households.deleted_at`:
-- soft-delete the family, re-attach it to a second partner while the function's
-- `h.deleted_at IS NULL` filters it out, then restore it. The end state is a live family
-- whose enquiry and household name different senders — exactly what that migration exists
-- to make impossible, reached with three statements the console legitimately issues.
--
-- WHY THE TRANSITION-ONLY DESIGN IS KEPT. 0013 explains it and it is still right: firing
-- on every UPDATE permanently locks an imported or legacy row that lacks a physician, so
-- it could never be edited again, including to add one. The fix is therefore to widen
-- what counts as a transition, not to drop the condition.
--
-- A RESTORE IS A TRANSITION. So is a reparent. Both make a row live under rules it was
-- not judged against while it was out of scope.

CREATE OR REPLACE FUNCTION assert_physician_for_skilled() RETURNS trigger AS $$
DECLARE phys text;
BEGIN
  IF NEW.care IN ('skilled_nursing','post_surgical','hospice_support')
     AND NEW.status IN ('referred','active')
     AND NEW.deleted_at IS NULL
     AND (TG_OP = 'INSERT'
          OR OLD.status IS DISTINCT FROM NEW.status
          OR OLD.care IS DISTINCT FROM NEW.care
          -- Coming back from a soft delete. While `deleted_at` was set, 0044's guard on
          -- `households.physician_name` skipped this case entirely, so the physician
          -- could be cleared in the gap. This is the moment to re-ask.
          OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
          -- Moving to another household means the physician on the record is a different
          -- person's physician, or nobody's. The same question, about a new row.
          OR OLD.household_id IS DISTINCT FROM NEW.household_id) THEN
    SELECT physician_name INTO phys FROM households WHERE id = NEW.household_id;
    IF phys IS NULL OR btrim(phys) = '' THEN
      -- The wording is 0013's, to the character. Changing it broke
      -- tests/invariants.test.ts' I11 assertion, which matches /no ordering physician/i
      -- through `expectRejection` — the helper that exists precisely so a refusal for the
      -- wrong reason cannot read as the right one. It did its job on this migration.
      RAISE EXCEPTION
        'Skilled case % cannot be referred: no ordering physician on household record',
        NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- `deleted_at` joins the column list. A constraint trigger with `UPDATE OF partner_id`
-- does not fire when only `deleted_at` changes, which is the whole of the dodge above.
--
-- `household_id` is not added because `households` has no such column; the enquiry side
-- already watches its own.
DROP TRIGGER IF EXISTS households_one_sender_per_family ON households;
CREATE CONSTRAINT TRIGGER households_one_sender_per_family
  AFTER INSERT OR UPDATE OF partner_id, deleted_at ON households
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION households_one_sender();

-- SECURITY DEFINER on both helpers, which every other cross-table helper in this schema
-- has and these two were written without. 0003's comment says why: a caller that may
-- write the row but not read the joined tables otherwise gets a silent PASS, because an
-- unreadable row is an absent row to a predicate. 0043 reads `households` and
-- `inquiries`; 0044 reads `cases`, `referrals` and `providers`.
CREATE OR REPLACE FUNCTION assert_one_sender_per_family(h_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE bad record;
BEGIN
  -- An enquiry that has not been converted has no family to be consistent with.
  IF h_id IS NULL THEN RETURN; END IF;

  SELECT i.id AS inquiry_id, i.partner_id AS on_enquiry, h.partner_id AS on_household
    INTO bad
    FROM households h JOIN inquiries i ON i.household_id = h.id
   WHERE h.id = h_id
     AND h.deleted_at IS NULL
     AND i.partner_id IS DISTINCT FROM h.partner_id
   -- Ordered, as of this migration. The row chosen only decides which disagreement the
   -- message names, so an unordered LIMIT 1 could not change pass from fail — but two
   -- identical databases giving two different errors for one act is how an error message
   -- stops being evidence, and this project has been bitten by an untied LIMIT nine times.
   ORDER BY i.received_at, i.id
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION
      'enquiry % was sent by %, household % by % — one sender, two columns',
      bad.inquiry_id, coalesce(bad.on_enquiry::text, 'nobody'),
      h_id, coalesce(bad.on_household::text, 'nobody')
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;

-- 0044's predicate, with the fallback turned the right way up. Its inner `coalesce` was
--
--   coalesce((SELECT bool_or(chapter_7_applies(p.type, c.care)) FROM referrals …),
--            chapter_7_applies(NULL, c.care))
--
-- which answers from the CARE TYPE ALONE when the referral rows cannot be read — so an RN
-- on a case filed as `companion` reads as not-Chapter-7 and the physician may be cleared.
-- 0013 and 0029 both coalesce the other way and say why: an unreadable input is a reason
-- to demand the paperwork, not to waive it. With SECURITY DEFINER above, the unreadable
-- case should not arise; the third argument is what decides it if it does anyway.
CREATE OR REPLACE FUNCTION household_has_live_chapter_7_case(h_id uuid)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
      FROM cases c
     WHERE c.household_id = h_id
       AND c.deleted_at IS NULL
       AND c.status IN ('referred', 'active')
       AND coalesce(
             -- Chapter 7 by the provider actually referred, where one has been.
             (SELECT bool_or(chapter_7_applies(p.type, c.care))
                FROM referrals r JOIN providers p ON p.id = r.provider_id
               WHERE r.case_id = c.id),
             -- No referral yet: the care type alone, which is what 0029's own predicate
             -- does with a NULL provider.
             chapter_7_applies(NULL, c.care),
             -- Neither answered. Demand the paperwork.
             true)
  );
$$;
