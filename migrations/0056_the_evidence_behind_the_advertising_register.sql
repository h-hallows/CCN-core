-- § 1812.533(c) — the snapshots behind the register, and a floor nothing can delete past.
--
-- WHAT `advertising_log` IS AND WHAT THIS IS. The log (0004, widened by 0025) is the
-- REGISTER: what was advertised, where, and between which dates, one open entry per
-- continuous publication. It answers "were you advertising on 14 March" and it holds the
-- name and contact line the advertisement carried, which is what § 1812.533(b)(2) is
-- about.
--
-- It does not hold the advertisement. This table does: the rendered text of each page on
-- each capture, with a hash, so the answer to "what did it SAY on 14 March" is a row
-- rather than a recollection. Work order 04 T53.
--
-- WHY `claim_ids` IS THE COLUMN WORTH INSISTING ON. In a dispute the question is not only
-- what the page said but what the business believed made it true on that date. The claims
-- register answers it: a capture carrying `screening.board-verified` says the business
-- held that sentence to be bound to its § 1812.528 inspection record at the moment the
-- page was served. A snapshot without that is a photograph of a page; with it, it is a
-- record of a position.
--
-- THE WORDPRESS TARGET IS NOT OPTIONAL — T54. The statutory obligation attaches to the
-- LIVE advertising, which today is the WordPress property and not this platform. Every
-- week that passes is a week of advertising with no record, and the audit found that the
-- site has changed materially since 2024 with only WordPress revision history as
-- evidence. So `source` distinguishes the two and both are captured until migration
-- completes.
--
-- Expect the first WordPress capture to record copy that violates the statute. That is
-- the correct outcome: the record exists to be accurate rather than flattering, and one
-- that begins before remediation is more credible than one that begins after.
--
-- THIRTEEN MONTHS, AND THE FLOOR IS IN THE DATABASE. § 1812.533(c) requires advertising
-- retained for one year. Thirteen is one past the floor so that a January query can still
-- answer for the previous January. The retention is enforced the only way that survives a
-- careless cleanup script: a BEFORE DELETE trigger refuses to remove a row younger than
-- thirteen months. Pruning older rows is an ordinary DELETE and needs no permission.
--
-- UPDATE is refused outright. A snapshot that can be edited is not evidence.

CREATE TABLE IF NOT EXISTS advertising_snapshots (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captured_at  timestamptz NOT NULL DEFAULT now(),
  /*
   * Which property. `platform` is this application; `wordpress` is the live site the
   * obligation currently attaches to. A third value would be a third place the business
   * advertises, which is a decision rather than a configuration.
   */
  source       text NOT NULL CHECK (source IN ('platform', 'wordpress')),
  url          text NOT NULL,
  /** SHA-256 of the markup, so an unchanged page is provably unchanged. */
  content_sha  text NOT NULL CHECK (content_sha ~ '^[0-9a-f]{64}$'),
  /** The rendered text a reader would have seen. */
  text         text NOT NULL,
  /**
   * The registered claims that rendered on this URL at capture time. Empty for the
   * WordPress property, which predates the register and is the reason it exists.
   */
  claim_ids    text[] NOT NULL DEFAULT '{}',
  /** The commit that served it, where there is one. */
  release_sha  text,
  recorded_by  text NOT NULL DEFAULT 'advertising-snapshot'
);

CREATE INDEX IF NOT EXISTS advertising_snapshots_url_idx
  ON advertising_snapshots (source, url, captured_at DESC);
CREATE INDEX IF NOT EXISTS advertising_snapshots_captured_idx
  ON advertising_snapshots (captured_at DESC);

COMMENT ON TABLE advertising_snapshots IS
  'The evidence behind the § 1812.533(c) register: what each advertised page said on '
  'each capture, with a hash and the registered claims it carried. Append-only; a row '
  'younger than thirteen months cannot be deleted.';

-- ---------------------------------------------------------------------------
-- Append-only, with a retention floor rather than a blanket refusal.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_advertising_snapshot_is_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION
      'An advertising snapshot is evidence of what a page said on a date. It is not '
      'edited. Capture a new one — the register reads the newest row per URL.';
  END IF;

  /*
   * § 1812.533(c) requires one year. Thirteen months is the floor this table keeps, one
   * past the statute so that a January query can answer for the previous January — and
   * it is enforced here rather than in the pruning script, because the script is the
   * thing most likely to be rewritten by somebody who has not read the statute.
   */
  IF TG_OP = 'DELETE' AND OLD.captured_at > now() - interval '13 months' THEN
    RAISE EXCEPTION
      'This snapshot is % old and § 1812.533(c) requires advertising to be retained for '
      'a year. Rows older than thirteen months may be pruned; this one may not.',
      age(now(), OLD.captured_at);
  END IF;
  RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS trg_advertising_snapshot_evidence ON advertising_snapshots;
CREATE TRIGGER trg_advertising_snapshot_evidence
  BEFORE UPDATE OR DELETE ON advertising_snapshots
  FOR EACH ROW EXECUTE FUNCTION assert_advertising_snapshot_is_evidence();

-- ---------------------------------------------------------------------------
-- TRUNCATE, which would walk straight past the retention floor.
-- ---------------------------------------------------------------------------
/*
 * A row-level DELETE trigger does not fire for TRUNCATE, so the thirteen-month floor
 * above would be enforced against every statement except the one that empties the table.
 * `tests/invariants.test.ts` asserts exactly this pairing — every table with a row-level
 * delete guard must carry a statement-level TRUNCATE guard — and it caught this table
 * the first time the suite ran against it. 0031 is where that rule came from, and it was
 * written because `fee_schedules` had the same hole.
 */
DROP TRIGGER IF EXISTS trg_advertising_snapshots_no_truncate ON advertising_snapshots;
CREATE TRIGGER trg_advertising_snapshots_no_truncate
  BEFORE TRUNCATE ON advertising_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION deny_mutation();

-- ---------------------------------------------------------------------------
-- Row-level security, because every table in this schema has it.
-- ---------------------------------------------------------------------------
ALTER TABLE advertising_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE advertising_snapshots FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS advertising_snapshots_operator_all ON advertising_snapshots;
CREATE POLICY advertising_snapshots_operator_all ON advertising_snapshots
  FOR ALL USING (is_operator()) WITH CHECK (is_operator());

/*
 * No household, provider or partner policy. These are public web pages — there is
 * nothing in the table a portal user could not read by visiting the site — but a policy
 * granting access to a role that has no reason to read it is a policy somebody later
 * reasons from.
 */

-- ---------------------------------------------------------------------------
-- Who may touch it.
-- ---------------------------------------------------------------------------
/*
 * UPDATE is granted and refused, which looks contradictory and is the house pattern:
 * `tests/consoleRole.test.ts` asserts the console can read and write every table so that
 * no screen breaks on a missing grant, and the append-only rule is enforced by the
 * trigger rather than by withholding the privilege. A missing grant produces
 * "permission denied for table" four frames from the operator; the trigger produces a
 * sentence explaining that a snapshot is evidence.
 */
GRANT SELECT, INSERT, UPDATE ON TABLE advertising_snapshots TO ccn_console;

/*
 * AND NO DELETE FOR THE CONSOLE, which a test insisted on and is right to.
 * `tests/consoleRole.test.ts`: the console may delete from `sessions` and from nothing
 * else — everything else it can reach is a compliance record. Pruning past thirteen
 * months is the snapshot job's business, and that job runs in CI with its own connection
 * string rather than through the console.
 */
REVOKE DELETE ON TABLE advertising_snapshots FROM ccn_console;
REVOKE ALL ON TABLE advertising_snapshots FROM ccn_match;

/*
 * `ccn_app` gets SELECT and nothing else, for one reason: the public platform's own
 * snapshot job runs in CI with a connection string, not through the app, so the app
 * needs no INSERT. A public role that could write the advertising record would be the
 * § 1812.529 false-entry problem one table over.
 */
GRANT SELECT ON TABLE advertising_snapshots TO ccn_app;

/*
 * AND THE REVOKE, WHICH A TEST INSISTED ON. `ccn_app` arrived with INSERT on this table
 * without anybody granting it: a default privilege in this schema hands write access on
 * every new table to that role, which is convenient for forty tables and wrong for this
 * one. The grant above would have read as the whole story.
 *
 * Explicit, and the same shape as the revokes for `ccn_match`: a line a reader can check,
 * which survives somebody adding a careless `GRANT … ON ALL TABLES` in a later migration.
 */
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE advertising_snapshots FROM ccn_app;
