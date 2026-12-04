-- One `sessions` table, two applications, and nothing in the schema saying which is which.
--
-- WHAT THE BOUNDARY IS MADE OF TODAY. `users` and `sessions` are shared by all four
-- audiences and both applications. A session row records a user and a token hash and
-- nothing about who issued it. What keeps a household's session from being an operator's
-- is two predicates in two repositories, each enforcing the line from its own side:
--
--   CCN-Registry  lib/auth.ts      ... AND u.role = 'operator'
--   CCN-external  lib/session.ts   if (row.role === 'operator') return null;
--
-- One SQL clause and one line of TypeScript. Both are tested, each by its own
-- repository — `CCN-Registry: tests/auth.test.ts` and
-- `CCN-external: tests/sessionShape.test.ts` — so relaxing either is caught there and
-- nowhere else, and a third consumer of this table would inherit neither. NEXT.md has
-- said "the database should carry it" since the asymmetry was found.
--
-- WHAT THIS DOES. Records the audience on the row, derives it from the user's role so it
-- cannot disagree, and refuses a row that claims otherwise. After this, "which
-- application minted this session" is a fact in the table rather than an inference from
-- the role, and a session for a household can never be stamped `console` — not by a
-- future application, not by a hand-written INSERT, not by a predicate somebody relaxed.
--
-- IT IS NOT THE WHOLE JOB, and the remaining half is worth naming. The lookups still
-- have to ASK for their own audience; a column cannot make a query filter on it. What
-- changes is that the filter now has something true to filter on, enforced for every
-- writer, instead of each application re-deriving the boundary from `users.role`. Each
-- app adds `AND audience = …` as the next step, and `ccn_console` gaining a policy on
-- this table — now possible, because the console drops to its own role as of 0040 — is
-- what would make the console unable to SEE a portal session at all.
--
-- DELIBERATELY BACKWARD COMPATIBLE. The trigger DERIVES the column when an INSERT omits
-- it, which is what both deployed applications do today. So this migration can be
-- applied to a running deployment before either application knows the column exists,
-- and neither breaks. A NOT NULL column that the caller had to supply would have meant
-- migrating the database and both apps in one co-ordinated step, with a window in which
-- nobody could sign in to either.
-- ---------------------------------------------------------------------------
CREATE TYPE session_audience AS ENUM ('console','portal');

ALTER TABLE sessions ADD COLUMN audience session_audience;
COMMENT ON COLUMN sessions.audience IS
  'Which application minted this session. Derived from the user''s role by '
  'derive_session_audience() and refused if it disagrees. See migration 0041.';

-- ---------------------------------------------------------------------------
-- The mapping, as a function rather than a CASE repeated in three places.
-- ---------------------------------------------------------------------------
-- Operator means the console; every other role is the public platform's portal. The
-- enum has four values and this is a two-way split, so it is written as "operator or
-- not" rather than as a list — a fifth role added later gets the portal by default,
-- which is the safe direction: it would be refused the console rather than admitted to
-- it.
CREATE OR REPLACE FUNCTION session_audience_for(r user_role)
  RETURNS session_audience LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN r = 'operator' THEN 'console' ELSE 'portal' END::session_audience;
$$;

-- ---------------------------------------------------------------------------
-- The backfill, before the trigger exists.
-- ---------------------------------------------------------------------------
-- `sessions` carries no row-level BEFORE UPDATE or DELETE trigger at this point — 0001
-- created the table, 0024 added an index, 0040 granted a DELETE — so this needs no
-- stand-down. `tests/migrationBackfills.test.ts` is the rule that checks that claim
-- rather than taking it on trust, and the trigger below is created AFTER this statement
-- on purpose: the other order would need the stand-down that 0027 and 0033 learned the
-- hard way.
UPDATE sessions s
   SET audience = session_audience_for(u.role)
  FROM users u
 WHERE u.id = s.user_id
   AND s.audience IS NULL;

ALTER TABLE sessions ALTER COLUMN audience SET NOT NULL;

-- ---------------------------------------------------------------------------
-- Derived on the way in, and refused if the caller contradicts it.
-- ---------------------------------------------------------------------------
-- BEFORE INSERT, so the derived value satisfies NOT NULL: a BEFORE trigger runs before
-- constraints are checked, which is what lets the deployed applications go on inserting
-- without naming the column.
--
-- Both branches matter. Deriving a NULL is what keeps today's callers working. Refusing
-- a mismatch is the invariant: it is the statement that a household's session cannot be
-- labelled as the console's, whoever writes the row and whatever their reason.
CREATE OR REPLACE FUNCTION derive_session_audience() RETURNS trigger AS $$
DECLARE r user_role;
BEGIN
  SELECT role INTO r FROM users WHERE id = NEW.user_id;
  IF r IS NULL THEN
    RAISE EXCEPTION 'a session needs a user that exists';
  END IF;

  IF NEW.audience IS NULL THEN
    NEW.audience := session_audience_for(r);
  ELSIF NEW.audience <> session_audience_for(r) THEN
    RAISE EXCEPTION
      'a % user cannot hold a % session: sessions are not shared between the console '
      'and the portal', r, NEW.audience;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_session_audience
  BEFORE INSERT OR UPDATE ON sessions
  FOR EACH ROW EXECUTE FUNCTION derive_session_audience();

-- ---------------------------------------------------------------------------
-- And a role cannot be changed out from under a session.
-- ---------------------------------------------------------------------------
-- The trigger above fires on `sessions`, so it cannot see a role that changes afterwards:
-- flip a household user to 'operator' and their existing rows still say `portal`, which
-- is the drift this column exists to prevent. Nothing in either application changes
-- `users.role` — the only writes are to `disabled_at` and `last_seen_at`, checked — so
-- this refuses something no code path does today, which is the right time to refuse it.
--
-- It asks for the sessions to be ended first rather than ending them itself. A trigger
-- that silently deleted somebody's sessions would be a trigger that logs nobody out of
-- anywhere visibly, and `operator-revoke` and `revokeAccess` are the paths that end
-- access on purpose and record it.
CREATE OR REPLACE FUNCTION assert_role_change_has_no_sessions() RETURNS trigger AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
     AND EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = NEW.id) THEN
    RAISE EXCEPTION
      'this user holds sessions minted for a %; end them before changing the role, or '
      'the session rows outlive the audience they were issued for', OLD.role;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_user_role_sessions
  BEFORE UPDATE OF role ON users
  FOR EACH ROW EXECUTE FUNCTION assert_role_change_has_no_sessions();

CREATE INDEX sessions_audience_idx ON sessions (audience);
