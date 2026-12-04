-- The console's connection has never been subject to a single policy, and this is the
-- role that will make it subject to all of them.
--
-- WHAT IS WRONG TODAY. Both applications connect as `postgres`. On the embedded PGlite
-- that role is a superuser; on the deployed Supabase database it is
-- `rolsuper = false, rolbypassrls = true`. Either exemption means NO policy on any table
-- applies to that connection — FORCEd or not, claim or no claim. So `FORCE ROW LEVEL
-- SECURITY` on all forty tables, the four-role matrix in 0003, `is_operator()` and
-- `current_household()` constrain the public platform's portal paths, which drop to
-- `ccn_app`, and constrain nothing the console does. INVARIANTS.md I16 states it, and
-- `tests/rls.test.ts` asserts it so it cannot drift quietly.
--
-- WHY NOT `ccn_app`. INVARIANTS.md says plainly: the console writes to tables `ccn_app`
-- has no GRANT on, `sessions` among them, and that file forbids adding DELETE grants to
-- it — correctly, because `ccn_app` is the role the public front door runs as, and a
-- DELETE there is a DELETE available to an unauthenticated visitor's code path. The same
-- paragraph gives the answer: "doing it properly means a third role between the two".
-- This is that role.
--
-- (NEXT.md proposed `GRANT DELETE ON TABLE sessions TO ccn_app` instead. That
-- contradicts the invariants file, which is the senior document, and the contradiction
-- is noted there now rather than silently resolved in whichever direction a later reader
-- happens to open first.)
--
-- WHAT THIS DOES NOT DO. Nothing connects as this role and nothing drops to it yet. The
-- console's 112 `getDb()` call sites still run on the owner's handle, so the console's
-- authorization today is still its own code — `requireOperator()` — and not the
-- database's. The remaining step is wrapping those call sites in
-- `withRole(handle, 'ccn_console', operatorClaims(), …)`, which is verifiable against the
-- live console and should not be inferred. The ordering is the reason this migration
-- comes first and alone: a `DATABASE_URL` pointed at a constrained role before the
-- wrappers exist means the console reads nothing at all.
--
-- `tests/consoleRole.test.ts` proves the role constrains what it is supposed to
-- constrain, so this is a verified mechanism waiting to be adopted rather than a role
-- somebody will have to re-derive the intent of.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ccn_console') THEN
    -- NOBYPASSRLS and NOSUPERUSER are the entire point and are stated rather than
    -- assumed: they are the defaults, and a default is not a decision somebody can read.
    CREATE ROLE ccn_console NOLOGIN NOBYPASSRLS NOSUPERUSER;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'could not create role ccn_console; create it by hand and re-grant';
END $$;

GRANT USAGE ON SCHEMA public TO ccn_console;

-- The coarse layer. `operator_all` on every table is `USING (is_operator())`, and
-- `is_operator()` reads the request claim rather than the Postgres role — so a
-- connection that has dropped to this role AND set the operator claim satisfies every
-- operator policy. The GRANTs are therefore what stops the console reaching a table it
-- has no business in, and the policies are what stop it reaching a row.
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ccn_console;

-- DELETE on exactly one table, and these are the only three deletes in the console:
-- `lib/auth.ts` ends the operator's other sessions on sign-in and the current one on
-- sign-out, and `lib/domain/portalAccess.ts` ends a portal user's sessions inside the
-- transaction that disables them. `sessions` holds live sign-ins, not compliance.
--
-- Nothing else, ever. The compliance tables are append-only and their triggers say so,
-- but a trigger is a second opinion: without the GRANT the statement is refused before
-- any trigger is consulted. TRUNCATE is not granted either — migration 0031 exists
-- because truncate is a deletion that the delete triggers do not see.
GRANT DELETE ON TABLE sessions TO ccn_console;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ccn_console;

-- SEQUENCES get default privileges and TABLES deliberately do not.
--
-- A sequence is an implementation detail of a `bigserial` column: nobody decides to add
-- one, so nobody will remember to grant it, and the failure is an INSERT that is
-- permitted on the table and refused on its sequence. 0005 grants
-- `rate_limit_hits_id_seq` by name, which is exactly that trap having been stepped in
-- once already.
--
-- A TABLE is a decision. 0003 gave `ccn_app` blanket default privileges on tables and
-- 0034 then had to REVOKE the table privilege and grant a function instead, because the
-- blanket grant had quietly included something it should not have. So a new table is
-- granted to this role on purpose or not at all — and `tests/consoleRole.test.ts` fails
-- naming any table that has been left out, so "not at all" is loud rather than a console
-- that cannot read a screen nobody has opened yet.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO ccn_console;

-- The owner has to be able to become it. On Supabase `postgres` is not a superuser, so
-- `SET LOCAL ROLE ccn_console` needs membership; the creator of a role is granted that
-- automatically on PostgreSQL 16 and later, but a role created by hand on an older
-- server, or by a different administrator, would not be. Guarded, because this statement
-- needs ADMIN OPTION and failing to get it is not a reason to fail the migration.
DO $$
BEGIN
  EXECUTE format('GRANT ccn_console TO %I', current_user);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'could not grant ccn_console to %; grant it by hand before pointing the console at it', current_user;
END $$;

COMMENT ON ROLE ccn_console IS
  'The operator console''s application role: no BYPASSRLS, no superuser, DELETE on '
  'sessions only. Paired with the operator claim via withRole(). Nothing connects as '
  'it until the console''s call sites are wrapped — see migration 0040 and INVARIANTS.md I16.';
