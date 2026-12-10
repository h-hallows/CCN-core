-- 0067 — the three statements standing between CCN-external and its own role.
--
-- The console was given a constrained role and the public platform never was. 0040 and
-- 0045 created `ccn_console` (NOBYPASSRLS, NOSUPERUSER), `mint-console-password.mjs`
-- gave it a login, and every console read goes through it. CCN-external still connects
-- as the schema OWNER, which on the deployed database holds `rolbypassrls` — so
-- row-level security on the four-audience surface rests on `asPortalUser` dropping
-- privilege inside the process, and the control on THAT is a test which greps `lib/` for
-- `await getDb()` against a ten-entry allow-list. One new module added to that list with
-- a plausible reason runs with RLS bypassed, against households, door codes, licence
-- numbers and session token hashes.
--
-- `scripts/sql/app-role.sql` says this cannot be done yet because "ccn_app has no
-- DELETE, and the console deletes from `sessions`". THAT NOTE IS STALE: 0040:67 is
-- `GRANT DELETE ON TABLE sessions TO ccn_console`, which is precedent for exactly the
-- narrow grant it says is missing.
--
-- But the narrow grant is the wrong answer here, because I16 and 0003:359 say `ccn_app`
-- has DELETE on nothing and that is a property worth keeping literally true: the role
-- the unauthenticated front door runs as should not be able to delete a row anywhere,
-- for any reason. So the three statements move behind functions instead, and the role
-- gets EXECUTE rather than DELETE.
--
-- WHAT IS LEFT AFTER THIS IS A PASSWORD AND AN ENVIRONMENT VARIABLE, which are a
-- deployment's to set and not a migration's.

-- ---------------------------------------------------------------------------
-- 1. Replacing a portal user's sessions at sign-in.
-- ---------------------------------------------------------------------------
--
-- `startSession` deletes every session for the user and issues one. The delete is the
-- point: without it a user accumulated a live row per sign-in for fourteen days each.
--
-- SCOPED TO `portal`, WHICH IS A REAL CONSTRAINT RATHER THAN A FLOURISH. The public
-- platform has no business ending a console session, and saying so here means it cannot
-- — a compromised `ccn_app` connection cannot sign the operator out of the tool they
-- would use to notice. 0041 already refuses a row whose audience disagrees with the
-- user's role, so this is the same boundary read from the other side.
--
-- It takes the user id because that is what the caller holds at sign-in: the invite
-- token has already been consumed by then, so there is no token to authorise with. The
-- exposure is unchanged from today — the application has always been able to do this —
-- and what changes is that it can no longer do anything ELSE with a DELETE.
CREATE OR REPLACE FUNCTION replace_portal_sessions(p_user uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE removed integer;
BEGIN
  DELETE FROM sessions WHERE user_id = p_user AND audience = 'portal';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Signing out.
-- ---------------------------------------------------------------------------
--
-- Takes the TOKEN HASH, not a user id, and that is the better authorisation: possession
-- of the token is what entitles somebody to end the session it names. A caller holding
-- one hash can end exactly one session and cannot enumerate others, because the hash is
-- a SHA-256 of a token it would have to already have.
--
-- Portal-scoped for the same reason as above.
CREATE OR REPLACE FUNCTION end_portal_session(p_token_hash text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE removed integer;
BEGIN
  DELETE FROM sessions
   WHERE token_hash = p_token_hash AND audience = 'portal';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END $$;

-- ---------------------------------------------------------------------------
-- 3. The rate-limit sweep.
-- ---------------------------------------------------------------------------
--
-- `lib/rateLimit.ts` prunes rows older than a day on roughly one request in fifty. It is
-- housekeeping on a table that holds a per-route salted hash of a caller's IP and
-- nothing else, so there is no subject to authorise against — which is why it takes no
-- argument and the retention is decided HERE rather than passed in. A caller that could
-- name the interval could empty the table.
CREATE OR REPLACE FUNCTION prune_rate_limit_hits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE removed integer;
BEGIN
  DELETE FROM rate_limit_hits WHERE at < now() - interval '1 day';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END $$;

-- ---------------------------------------------------------------------------
-- 4. EXECUTE, not DELETE.
-- ---------------------------------------------------------------------------
--
-- Revoked from PUBLIC first, because this schema grants EXECUTE to PUBLIC by default on
-- every function and these three delete rows. `ccn_app` is the only role that needs
-- them; the console does its own session work through `ccn_console`, which 0040 gave a
-- real DELETE on `sessions` for.
REVOKE EXECUTE ON FUNCTION replace_portal_sessions(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION end_portal_session(text)      FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION prune_rate_limit_hits()       FROM PUBLIC;

GRANT EXECUTE ON FUNCTION replace_portal_sessions(uuid) TO ccn_app;
GRANT EXECUTE ON FUNCTION end_portal_session(text)      TO ccn_app;
GRANT EXECUTE ON FUNCTION prune_rate_limit_hits()       TO ccn_app;

COMMENT ON FUNCTION replace_portal_sessions(uuid) IS
  'Ends every PORTAL session for a user, so sign-in can issue one. Exists so ccn_app '
  'needs no DELETE grant: I16 says the role the front door runs as can delete nothing, '
  'and that is worth keeping literally true. Cannot touch a console session.';
