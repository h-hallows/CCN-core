-- 0065 — three access paths the code already describes and the schema did not provide.
--
-- Each of these is an index a comment asserts. That is the common thread and the reason
-- they are in one migration: a file that says "this lets the planner use the index
-- instead of calling a SECURITY DEFINER function once per row" is read by the next
-- person as a settled question, so a missing index there is worse than a missing index
-- nobody has written about.

-- ---------------------------------------------------------------------------
-- 1. The writes in the audit log, which the reads were buried under.
-- ---------------------------------------------------------------------------
--
-- `recentWrites` is the default panel on /audit, and it is:
--
--   SELECT … FROM audit_log WHERE action <> 'read' ORDER BY at DESC, id LIMIT 200
--
-- `audit_log_at_idx (at DESC)` exists, but `action <> 'read'` is a negated predicate it
-- cannot satisfy — so this walks index entries in `at DESC` order and fetches heap
-- tuples until it has found 200 non-read rows.
--
-- THE RATIO IS THE PROBLEM AND IT GETS WORSE. The function's own comment says "the log
-- is mostly reads, so the writes are the needle", and reads grow much faster than
-- writes: one page view writes several read rows. So the number of entries walked per
-- result row grows over time while the result set stays at 200. At 95 per cent reads
-- that is around four thousand index entries and heap fetches to return two hundred.
--
-- Partial on exactly the query's predicate, so the index holds only write rows: 200
-- entries read for 200 rows, no filtering and no heap fetches for tuples that get
-- discarded. `(at DESC, id)` matches the ORDER BY, so the sort goes too. It stays small
-- by construction — writes are the minority of this table and increasingly so.
CREATE INDEX IF NOT EXISTS audit_log_writes_idx
  ON audit_log (at DESC, id)
  WHERE action <> 'read';

-- ---------------------------------------------------------------------------
-- 2. The documents a household may see, which had no partial index at all.
-- ---------------------------------------------------------------------------
--
-- `lib/documents.ts` states the reasoning and the schema did not back it:
--
--   "The WHERE narrows; it does not authorise. Both predicates are already required by
--    `documents_household_select`, so dropping them could not widen what comes back —
--    but having them here lets the planner use the partial-index-shaped access path
--    instead of evaluating `household_owns_case()`, a SECURITY DEFINER function, once
--    per row in the table."
--
-- 0015 created `documents_provider`, `documents_household`, `documents_case` and
-- `documents_credential`, and NONE of them is partial on `visible_to_subject AND
-- redacted_at IS NULL`. The query supplies no id column, so there was nothing to seek
-- on, and the policy's `OR` across two access paths — one of them that same SECURITY
-- DEFINER function — defeats an index path even where the planner pushes the first half.
-- So the read was a scan with `household_owns_case()` evaluated per surviving row:
-- exactly the cost the comment says it avoids.
--
-- Partial on the two predicates the query and the policy both state, so these hold only
-- rows that can ever be returned. Redacted rows are excluded, and so are the internal
-- credential documents — `visible_to_subject = false`, which 0015 records as the NORMAL
-- state for provider-submitted paper, and therefore most of this table over time.
--
-- Id first because that is the seek; `uploaded_at DESC` second to serve the ORDER BY.
CREATE INDEX IF NOT EXISTS documents_household_visible_idx
  ON documents (household_id, uploaded_at DESC)
  WHERE visible_to_subject AND redacted_at IS NULL;

CREATE INDEX IF NOT EXISTS documents_case_visible_idx
  ON documents (case_id, uploaded_at DESC)
  WHERE visible_to_subject AND redacted_at IS NULL;

CREATE INDEX IF NOT EXISTS documents_provider_visible_idx
  ON documents (provider_id, uploaded_at DESC)
  WHERE visible_to_subject AND redacted_at IS NULL;

-- The four indexes 0015 created are NOT dropped. They serve reads that supply an id and
-- do not filter on visibility — the operator console's, which sees redacted rows and
-- internal paper precisely because it is the console. Two shapes of question, two sets
-- of indexes; the partial ones are small enough that this is not a real cost.
