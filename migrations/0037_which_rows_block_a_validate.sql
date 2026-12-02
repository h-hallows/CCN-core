-- Five NOT VALID constraints, and nothing said which rows were stopping them.
--
-- Each one was added NOT VALID on purpose, and the reasoning is written at each site:
-- the rows already in the table are the drift, and the constraint is about what may be
-- written from here on. 0004 said it plainest about `nurse_license_inspected` — "run
-- VALIDATE CONSTRAINT once the operator has worked through the existing nurses" — and
-- no migration ever has, because nobody could see what was left.
--
-- A NOT VALID constraint is a promise deferred. It binds every new row, and the old rows
-- sit behind it indefinitely with no queue, no count and no screen. That is not the same
-- as a constraint that holds; the difference is exactly the rows this view lists.
--
-- NOT FABRICATED, which is why they stay NOT VALID. Filling in an `inspected_at` nobody
-- inspected on would be the § 1812.528 record saying a licence was physically examined
-- when it was not — the same false entry § 1812.529 prohibits, in a different column.
-- The work is an operator's and the view is the queue for it.
--
-- FIVE, NOT TWELVE. Twelve is the number of `NOT VALID` occurrences in the migration
-- files; several migrations DROP and re-ADD the same named constraint to widen a
-- vocabulary, and each re-add replaces the one before. The database has five distinct
-- ones, which is the number that matters and the reason this is read from the catalogue
-- rather than from a list.

CREATE OR REPLACE FUNCTION unvalidated_constraint_violations()
RETURNS TABLE (
  table_name      text,
  constraint_name text,
  definition      text,
  violating_rows  bigint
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
           pg_get_constraintdef(con.oid) AS def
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

    EXECUTE format('SELECT count(*) FROM %s WHERE NOT (%s)', c.tbl, expr) INTO n;

    table_name := c.tbl;
    constraint_name := c.name;
    definition := c.def;
    violating_rows := n;
    RETURN NEXT;
  END LOOP;
END $$;

COMMENT ON FUNCTION unvalidated_constraint_violations() IS
  'Every NOT VALID CHECK constraint in the schema and how many existing rows stop it '
  'being validated. Read from the catalogue, so a constraint added later appears '
  'without anybody adding it here.';

-- A view, so the console can query it like a table and so `security_invoker` is explicit
-- rather than inherited. Invoker rights: a caller who cannot read `credentials` must not
-- learn how many of them are missing an inspection date through this.
CREATE VIEW v_unvalidated_constraint_violations
WITH (security_invoker = true) AS
SELECT * FROM unvalidated_constraint_violations();

COMMENT ON VIEW v_unvalidated_constraint_violations IS
  'The VALIDATE CONSTRAINT queue. A row with violating_rows = 0 is a constraint that '
  'could be validated now; a row above zero is work for an operator, and the constraint '
  'stays NOT VALID until it is done — filling the field in would be a fabricated record.';
