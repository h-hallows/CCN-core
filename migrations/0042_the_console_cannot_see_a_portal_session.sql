-- The console asks not to be shown a portal session. Now it cannot be shown one.
--
-- WHERE THIS LEAVES OFF. 0041 put the audience on the row and refuses one that disagrees
-- with the user's role, and both applications now assert their own audience when minting
-- and require it when looking up. That is two predicates and a database invariant, and
-- it is still a QUERY asking the right question: `AND s.audience = 'console'` is a clause
-- somebody can delete. The remaining step is to make the wrong row invisible rather than
-- merely unasked for.
--
-- WHY IT IS POSSIBLE ONLY NOW. Until migration 0040 the console had no Postgres role of
-- its own: it connected as the owner, which holds `rolbypassrls` on the deployed
-- database, so no policy on this table could have applied to it. `ccn_console` exists,
-- and as of the call-site conversion every console statement runs as it.
--
-- THE CIRCULARITY THIS SOLVES. `getOperator` reads `sessions` and `users` to decide
-- WHETHER the caller is an operator. It could not do that under the operator claim —
-- the claim is what the answer is supposed to justify, and `operator_all` would show it
-- every session in the table. So that one read ran on the owner's handle and was the
-- one place in the console where application code was the whole control. It can now drop
-- to `ccn_console` with NO claim, and these two policies are what let it see exactly the
-- rows it is entitled to and nothing else: operator sessions, and operator users.
--
-- A household's session is then not refused, not filtered by a predicate the code
-- supplies — it is not there. Deleting `AND s.audience = 'console'` from the query would
-- change nothing about what comes back.
--
-- NAMING A ROLE IN A POLICY IS NEW IN THIS SCHEMA, and deliberate. Every policy in 0003
-- is role-agnostic and keyed on a claim: `is_operator()`, `current_user_id()`. That is
-- right for the four audiences, which share one role and differ only by claim. This is a
-- different kind of statement — "this Postgres role may see these rows without claiming
-- anything" — and it is only safe because `ccn_console` is NOLOGIN and reachable only by
-- the console's own process dropping into it.
--
-- POLICIES ARE ADDITIVE, so these widen nothing for the claim-bearing path: with the
-- operator claim `operator_all` already matches every row, and these matter only when
-- there is no claim at all. SELECT only: the console's inserts into `sessions`
-- (consumeMagicLink) and deletes from it (signOut, revokeAccess) stay where they are.
-- ---------------------------------------------------------------------------
CREATE POLICY console_session_select ON sessions
  FOR SELECT TO ccn_console
  USING (EXISTS (
    SELECT 1 FROM users u WHERE u.id = sessions.user_id AND u.role = 'operator'
  ));

-- The join's other half. Without it the EXISTS above finds nothing, because a claimless
-- role matches no policy on `users` — `users_own_select` is keyed on
-- `current_user_id()`, which is a claim — and the lookup would return no rows for
-- anybody, which is a console nobody can sign in to.
--
-- No recursion: this policy is a plain predicate on `users` and refers to no other
-- table, so the EXISTS above resolves against it and stops.
CREATE POLICY console_operator_select ON users
  FOR SELECT TO ccn_console
  USING (role = 'operator');

COMMENT ON POLICY console_session_select ON sessions IS
  'A claimless ccn_console may read operator sessions only, so the console cannot be '
  'shown a portal session even by a query that forgets to ask. See migration 0042.';
COMMENT ON POLICY console_operator_select ON users IS
  'The other half of the session lookup''s join. Operator rows, SELECT only.';
