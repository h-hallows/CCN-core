-- The VALIDATE queue stopped scanning five tables on every page view.
--
-- WHAT 0037 BUILT, AND WHAT IT COSTS. `unvalidated_constraint_violations()` reads the
-- catalogue for every NOT VALID CHECK constraint and runs `count(*) FROM <table> WHERE
-- NOT (<expr>)` for each. That is exactly right as an answer and it is a sequential scan
-- per constraint, because a CHECK expression is not indexed and counting the rows that
-- fail it cannot be anything else. The console reads the view on EVERY render of
-- `/compliance`, so one operator refreshing a screen is five full scans of
-- `credentials`, `providers`, `cases`, `disclosures` and `fee_schedules`.
--
-- At today's row counts that is free, which is precisely why it would have been found
-- the hard way: the cost grows with the table and the screen stays the same. The
-- instrument that reports how healthy the schema is must not be the thing that makes it
-- slow, or it gets taken off the screen and then nobody sees the queue at all — which is
-- the state 0037 was written to end.
--
-- THE CEILING, AND WHY IT IS AN ESTIMATE. `pg_class.reltuples` is the planner's own row
-- estimate, maintained by ANALYZE and free to read. Above the ceiling the count is not
-- attempted and `violating_rows` is NULL, which is a THIRD state and not a zero:
--
--   0     — the constraint could be validated now
--   > 0   — rows to work through, and the constraint stays NOT VALID until they are
--   NULL  — not counted on this call, because the table is too big to scan for a screen
--
-- A NULL must never read as "nothing to do". The console's query now selects it
-- explicitly and the screen names it, because the alternative — a queue that quietly
-- drops its largest entries — is worse than the scan it was trying to avoid.
--
-- Pass NULL for no ceiling, which is what a deliberate check does: an operator asking
-- "what is left" accepts the scan, and a cron or a script should. The VIEW carries the
-- ceiling, because the view is what a screen reads.

DROP VIEW IF EXISTS v_unvalidated_constraint_violations;
DROP FUNCTION IF EXISTS unvalidated_constraint_violations();

CREATE OR REPLACE FUNCTION unvalidated_constraint_violations(max_rows bigint DEFAULT NULL)
RETURNS TABLE (
  table_name      text,
  constraint_name text,
  definition      text,
  violating_rows  bigint,
  estimated_rows  bigint
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  c record;
  expr text;
  n bigint;
BEGIN
  FOR c IN
    SELECT con.conrelid::regclass::text AS tbl,
           con.conname                  AS name,
           pg_get_constraintdef(con.oid) AS def,
           -- The planner's estimate. -1 means "never analysed", which is not a size and
           -- must not be read as a small one; it is normalised to NULL below so that an
           -- un-analysed table is counted rather than skipped.
           nullif(rel.reltuples, -1)::bigint AS est
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = rel.relnamespace
     WHERE con.contype = 'c'
       AND NOT con.convalidated
       AND ns.nspname = current_schema()
     ORDER BY 1, 2
  LOOP
    /*
     * `pg_get_constraintdef` returns `CHECK ((expr)) NOT VALID`. The expression between
     * is what a row has to satisfy, and a row VIOLATES a CHECK only when it evaluates
     * FALSE — a NULL passes, which is the rule a `NOT NULL`-shaped check relies on. So
     * `WHERE NOT (expr)` is exactly the violating set and `WHERE expr IS NOT TRUE`
     * would be wrong.
     */
    expr := regexp_replace(c.def, '^CHECK\s*\((.*)\)\s*NOT VALID$', '\1');
    IF expr = c.def THEN
      CONTINUE;  -- not the shape we can read; skip rather than guess
    END IF;

    IF max_rows IS NOT NULL AND c.est IS NOT NULL AND c.est > max_rows THEN
      -- Too big to scan for a screen. NULL, and the caller says so in words.
      n := NULL;
    ELSE
      EXECUTE format('SELECT count(*) FROM %s WHERE NOT (%s)', c.tbl, expr) INTO n;
    END IF;

    table_name := c.tbl;
    constraint_name := c.name;
    definition := c.def;
    violating_rows := n;
    estimated_rows := c.est;
    RETURN NEXT;
  END LOOP;
END $$;

COMMENT ON FUNCTION unvalidated_constraint_violations(bigint) IS
  'Every NOT VALID CHECK constraint in the schema and how many existing rows stop it '
  'being validated. Read from the catalogue, so a constraint added later appears '
  'without anybody adding it here. A table whose planner estimate exceeds max_rows is '
  'not scanned and reports violating_rows = NULL, which is "not counted" and never '
  '"none". Pass NULL for no ceiling.';

-- A view, so the console can query it like a table and so `security_invoker` is explicit
-- rather than inherited. Invoker rights: a caller who cannot read `credentials` must not
-- learn how many of them are missing an inspection date through this.
--
-- The ceiling lives here because the view is what a SCREEN reads. 50,000 rows is about a
-- decade of this business at the volume it is built for, and it is a scan that finishes
-- inside a page render rather than a number anybody has measured as a limit.
CREATE VIEW v_unvalidated_constraint_violations
WITH (security_invoker = true) AS
SELECT * FROM unvalidated_constraint_violations(50000);

COMMENT ON VIEW v_unvalidated_constraint_violations IS
  'The VALIDATE CONSTRAINT queue, for a screen. violating_rows = 0 is a constraint that '
  'could be validated now; above zero is work for an operator; NULL means the table was '
  'too large to scan on this call and nobody has counted it — not that there is nothing '
  'to do. Call unvalidated_constraint_violations(NULL) to count regardless.';
