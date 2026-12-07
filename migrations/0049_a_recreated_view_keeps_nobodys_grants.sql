-- Dropping a view drops its privileges with it, and 0048 dropped one.
--
-- WHAT HAPPENED, ON THE FIRST RUN OF THE SUITE AFTER 0048. Eight tests failed with
-- `permission denied for view v_unvalidated_constraint_violations`. 0048 had to DROP the
-- view to change the function's return type, and `GRANT` is not part of a view's
-- definition — it is a separate catalogue entry keyed on the object, so recreating the
-- object creates a new one with no privileges. 0040's
-- `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ccn_console` had
-- covered the old view and ran long before this one existed.
--
-- The console reads that view on `/compliance`, so the symptom would have been the
-- compliance screen raising a permission error for an operator — loud, which is the one
-- piece of luck in it. The quiet version of this mistake is a DROP and CREATE of a view
-- that something READS WITHOUT A GRANT because the connecting role owns it: the deployed
-- console now runs as `ccn_console`, which owns nothing, so there is no quiet version
-- here any more. That is the backstop doing its job.
--
-- Fixed forward rather than by editing 0048, which is published under a tag. An
-- environment that applied 0048 gets the grant from here; one that has applied neither
-- gets both in order, and the result is the same.
--
-- `CCN-core: tests/consoleRole.test.ts` now asserts the rule rather than this instance:
-- every view in the schema is readable by `ccn_console`. The next view somebody
-- recreates fails there instead of on a screen.

GRANT SELECT ON TABLE v_unvalidated_constraint_violations TO ccn_console;

-- `ccn_app` never had it: 0003's grants ran before 0037 created the view, so the public
-- platform has never been able to read it and has no reason to. Stated rather than
-- restored, so that the absence is a decision somebody can find.
