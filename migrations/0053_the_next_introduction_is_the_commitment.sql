-- What happens when the match is wrong, and why it cannot be "we will replace them".
--
-- THE QUESTION NOTHING ANSWERS. The live property says nothing about what happens if the
-- person who turns up is not right, and under direct contracting that is the buyer's
-- largest unspoken fear: they have hired a stranger with no recourse, and they are doing
-- it for a parent. A competitor who employs its staff answers this easily — it sends
-- somebody else. This registry cannot say that.
--
-- WHY THE OBVIOUS VERSION BREACHES THE STATUTE. I4: the registry cannot end a
-- household–provider relationship, and that is one of the nine factors. "We will replace
-- them" is the registry terminating an engagement it is not a party to, which is
-- § 1812.5095(b)(9) and UI Code § 687.2(i). The commitment has to be the thing the
-- registry actually does, which is introduce people.
--
-- SO: A RE-REFERRAL COMMITMENT. If the household decides the match is not working, the
-- registry introduces further candidates within a stated window, at no additional
-- referral fee. The household ends its own arrangement. The registry's obligation is the
-- next introduction, which is the only obligation it can lawfully have.
--
-- `reason` IS THE HOUSEHOLD'S OWN WORDS AND GOES NOWHERE NEAR THE PROVIDER. Free text,
-- never a taxonomy of provider performance — a dropdown of reasons is a performance
-- rating with the user interface of a form, and rolled up per provider it is I7 defeated
-- through a side door. Same failure mode as marketing consent in 0052, which is why both
-- are enforced in the schema: there is no provider policy on this table, the matcher's
-- role cannot read it, and `tests/rereferral.test.ts` asserts no aggregate path exists.
--
-- THE FEE RULE IS A TRIGGER, NOT A CHECK. "No fee inside the window" needs the case's
-- first introduction, which lives in another table, and a CHECK cannot cross one.

ALTER TABLE cases
  ADD COLUMN IF NOT EXISTS rereferral_window_days int NOT NULL DEFAULT 14
    CONSTRAINT cases_rereferral_window_sane CHECK (rereferral_window_days BETWEEN 1 AND 90);

/*
 * THE COLUMN GRANT, WHICH A NEW COLUMN ON `cases` ALWAYS NEEDS HERE, and a test caught
 * this within the minute. 0003 revokes `SELECT (household_profile)` on `cases` from
 * `ccn_app`, and in Postgres a column revoke against a table-level grant expands the
 * grant into per-column grants — so from then on every column added to `cases` is
 * ungranted to the portals until somebody says otherwise, and the portals read nothing
 * rather than reading too much. `tests/rls.test.ts` asserts exactly that and named this
 * column.
 *
 * Column-level, not table-level: `GRANT SELECT ON cases TO ccn_app` would put
 * `household_profile` back, which is the one column the whole arrangement exists to
 * withhold.
 */
GRANT SELECT (rereferral_window_days) ON TABLE cases TO ccn_app;

COMMENT ON COLUMN cases.rereferral_window_days IS
  'Days from the first introduction during which further introductions carry no '
  'additional referral fee. The published commitment is bound to this column and to the '
  'trigger that enforces it.';

CREATE TABLE IF NOT EXISTS rereferral_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL REFERENCES cases(id),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  /*
   * The household's own words, and deliberately not a vocabulary. Whatever they say here
   * is a statement about a working relationship this registry is not a party to; the
   * moment it becomes a list of options it becomes a provider rating.
   */
  reason        text,
  requested_by  text NOT NULL,
  fulfilled_at  timestamptz,
  fee_charged   boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS rereferral_requests_case_idx
  ON rereferral_requests (case_id, requested_at);

COMMENT ON TABLE rereferral_requests IS
  'A household saying the match is not working. The registry''s answer is the next '
  'introduction — never ending the engagement, which is I4. `reason` is the '
  'household''s own words and has no path to a provider record.';

-- ---------------------------------------------------------------------------
-- No fee inside the window.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_rereferral_is_free_inside_the_window()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  first_referral timestamptz;
  window_days int;
BEGIN
  IF NEW.fee_charged IS NOT TRUE THEN RETURN NEW; END IF;

  SELECT min(r.referred_at), max(c.rereferral_window_days)
    INTO first_referral, window_days
    FROM referrals r
    JOIN cases c ON c.id = r.case_id
   WHERE r.case_id = NEW.case_id;

  /*
   * No first referral means no window has started, and charging a re-referral fee for a
   * family who was never introduced to anybody is a different problem — refused here as
   * well, because the only honest reading of "additional referral fee" is additional to
   * a referral that happened.
   */
  IF first_referral IS NULL THEN
    RAISE EXCEPTION
      'A re-referral fee cannot be charged on a case with no first introduction on the '
      'record (case %).', NEW.case_id;
  END IF;

  IF NEW.requested_at <= first_referral + (coalesce(window_days, 14) || ' days')::interval THEN
    RAISE EXCEPTION
      'The published commitment is that further candidates inside % days of the first '
      'introduction carry no additional referral fee, and this request is inside that '
      'window (case %). The claim `service.rereferral-14d` is bound to this rule.',
      coalesce(window_days, 14), NEW.case_id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_rereferral_free_window ON rereferral_requests;
CREATE TRIGGER trg_rereferral_free_window
  BEFORE INSERT OR UPDATE OF fee_charged, requested_at ON rereferral_requests
  FOR EACH ROW EXECUTE FUNCTION assert_rereferral_is_free_inside_the_window();

-- ---------------------------------------------------------------------------
-- Who may see it. The household that wrote it, and the operator. Nobody else.
-- ---------------------------------------------------------------------------
ALTER TABLE rereferral_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE rereferral_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rereferral_operator_all ON rereferral_requests;
CREATE POLICY rereferral_operator_all ON rereferral_requests
  FOR ALL USING (is_operator()) WITH CHECK (is_operator());

DROP POLICY IF EXISTS rereferral_household_select ON rereferral_requests;
CREATE POLICY rereferral_household_select ON rereferral_requests
  FOR SELECT USING (
    current_role_name() = 'household'
    AND household_owns_case(rereferral_requests.case_id)
  );

DROP POLICY IF EXISTS rereferral_household_insert ON rereferral_requests;
CREATE POLICY rereferral_household_insert ON rereferral_requests
  FOR INSERT WITH CHECK (
    current_role_name() = 'household'
    AND household_owns_case(rereferral_requests.case_id)
    /*
     * A household cannot write the fee flag, in either direction. It is the registry's
     * statement about its own charge, and a family marking it false would be the
     * household vouching for the registry's compliance.
     */
    AND fee_charged IS FALSE
    AND fulfilled_at IS NULL
  );

/*
 * NO PROVIDER POLICY, and that is the enforcement rather than an omission. A provider
 * role reaching this table would be reading what a family said about working with them,
 * which is the § 687.2(e) problem I7 exists for. There is nothing to opt out of here:
 * the absence of a policy on a FORCEd table is a refusal.
 */

GRANT SELECT, INSERT, UPDATE ON TABLE rereferral_requests TO ccn_console;
GRANT SELECT, INSERT ON TABLE rereferral_requests TO ccn_app;
REVOKE ALL ON TABLE rereferral_requests FROM ccn_match;

-- ---------------------------------------------------------------------------
-- The audit vocabulary, widened for the new entity.
-- ---------------------------------------------------------------------------
/*
 * `audit_log.entity` carries a CHECK listing exactly the names TypeScript knows, and
 * `tests/audit.test.ts` asserts the two lists are identical in both directions — so
 * adding an entity to `src/domain/audit.ts` without widening this constraint is a test
 * failure, which is how this block came to exist. The parity is the point: an audit
 * entity the database refuses is an audit entry that is never written, and a silent gap
 * in the trail is worse than a loud one.
 *
 * NOT VALID for the same reason 0025 and 0026 were: the rows already in the table were
 * written under the old list, they are append-only, and validating against them would
 * either fail or require rewriting history.
 */
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_entity_vocabulary;

ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_entity_vocabulary CHECK (entity IN (
    'advertisement', 'assignment', 'audit_log', 'case', 'compliance', 'consent',
    'credential', 'credential_submission', 'disclosure', 'disclosure_log_export',
    'document', 'fee_schedule', 'fee_schedule_delivery', 'household', 'inquiry',
    'operator_session', 'provider', 'provider_application', 'published_shortlist',
    'rate_band', 'referral', 'referral_feedback', 'referral_partner',
    'rereferral_request',
    'service_failure', 'shortlist_request', 'timeline_entry', 'today',
    'unattributed_referral', 'user'
  )) NOT VALID;
