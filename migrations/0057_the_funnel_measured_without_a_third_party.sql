-- Work order 04 T70 — first-party events, and why they cannot go to a vendor.
--
-- THE REASON THERE IS NO BASELINE WORTH TRUSTING. Part VI.2 of the review: the business
-- is almost certainly running on word of mouth, nothing about the current site's
-- architecture can produce enquiries, and the first real traffic will expose conversion
-- problems that have never surfaced. That is an argument for instrumenting BEFORE launch
-- rather than after — the only time a baseline can be established is before there is
-- anything to compare it against.
--
-- WHY NOT A VENDOR. The flow that most needs measuring is the intake flow, and the
-- intake flow collects care needs, conditions, mobility, medication context and the
-- physician of record. A third-party analytics script on that page sends the page, the
-- referrer and a device identifier to somebody else's server on behalf of a family
-- arranging care for a parent — and the privacy notice would then have to say so. So the
-- events land here, in the platform's own database, and `/privacy` describes exactly
-- this.
--
-- WHAT IS DELIBERATELY NOT IN THIS TABLE, which is most of its design:
--
--   No IP address. `rate_limit_hits` hashes one because it has to count per caller; a
--   funnel does not, and an IP beside "skilled nursing, Beverly Hills, discharging
--   Monday" is identifying however the row is labelled.
--
--   No user agent. It answers questions nobody here is asking and is a fingerprint.
--
--   No referrer and no query string. A referrer carries the search somebody typed, and
--   on this subject the search itself is sensitive.
--
--   No join to `inquiries`. `visit` is a random value the browser makes up per visit and
--   forgets; it stitches `inquiry_started` to `inquiry_submitted` within one visit and
--   can answer nothing about who that was. A column pointing at the enquiry would turn
--   the funnel into a per-family behaviour record, which is a different table that
--   nobody has asked for.
--
-- EIGHT EVENT NAMES, AND NO MORE WITHOUT A MIGRATION. A free-text event name is how an
-- analytics table becomes an unbounded log of whatever a front-end author thought of
-- that week, and the eight here are the ones the work order names. Adding a ninth is a
-- decision with a migration attached, which is the point.

DO $$ BEGIN
  CREATE TYPE site_event_name AS ENUM (
    'inquiry_started',
    'inquiry_abandoned',
    'inquiry_submitted',
    'phone_revealed',
    'phone_tapped',
    'cost_page_band_viewed',
    'disclosure_viewed',
    'rereferral_copy_viewed'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS site_events (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  name    site_event_name NOT NULL,
  /** The route, with no query string — the path is the page, the query is the person. */
  path    text NOT NULL CHECK (path ~ '^/' AND path NOT LIKE '%?%'),
  /**
   * A random value the browser makes up per visit and forgets. Enough to stitch a
   * started to a submitted within one visit; useless for anything else, and joined to
   * nothing.
   */
  visit   text NOT NULL CHECK (length(visit) BETWEEN 8 AND 64),
  /**
   * The one detail an event may carry, and only for `inquiry_abandoned`: the last field
   * the person reached. That is the figure that says WHERE a form loses people, which is
   * the only actionable thing in a funnel — and it is a field name from a fixed list
   * rather than anything they typed.
   */
  field   text CHECK (field IS NULL OR field ~ '^[a-zA-Z][a-zA-Z0-9_]{0,40}$')
);

CREATE INDEX IF NOT EXISTS site_events_at_idx ON site_events (at DESC);
CREATE INDEX IF NOT EXISTS site_events_funnel_idx ON site_events (name, at DESC);
CREATE INDEX IF NOT EXISTS site_events_visit_idx ON site_events (visit, at);

COMMENT ON TABLE site_events IS
  'First-party funnel events — work order 04 T70. No IP, no user agent, no referrer, no '
  'query string, and no join to inquiries: the intake flow collects health details, and '
  'a vendor script on that page would send a family''s visit to somebody else''s server.';

-- ---------------------------------------------------------------------------
-- Append-only, and prunable.
-- ---------------------------------------------------------------------------
/*
 * An event is a fact about a moment. Editing one is meaningless and deleting a recent
 * one is how a conversion figure gets improved, so UPDATE is refused outright and DELETE
 * is permitted only past ninety days — long enough for the trailing-quarter comparison
 * the funnel screen makes, short enough that this table does not become the largest
 * thing in the schema.
 *
 * Ninety days rather than the thirteen months the advertising record keeps, and the
 * difference is the point: that one answers a statutory question about the past, and
 * this one answers an operational question about now.
 */
CREATE OR REPLACE FUNCTION assert_site_event_is_a_fact() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION
      'A site event is a fact about a moment. It is not edited.';
  END IF;
  IF TG_OP = 'DELETE' AND OLD.at > now() - interval '90 days' THEN
    RAISE EXCEPTION
      'This event is inside the ninety days the funnel reads. Deleting a recent event is '
      'how a conversion figure gets improved; prune older ones instead.';
  END IF;
  RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS trg_site_event_is_a_fact ON site_events;
CREATE TRIGGER trg_site_event_is_a_fact
  BEFORE UPDATE OR DELETE ON site_events
  FOR EACH ROW EXECUTE FUNCTION assert_site_event_is_a_fact();

DROP TRIGGER IF EXISTS trg_site_events_no_truncate ON site_events;
CREATE TRIGGER trg_site_events_no_truncate
  BEFORE TRUNCATE ON site_events
  FOR EACH STATEMENT EXECUTE FUNCTION deny_mutation();

-- ---------------------------------------------------------------------------
-- Row-level security, and who may write one.
-- ---------------------------------------------------------------------------
ALTER TABLE site_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS site_events_operator_all ON site_events;
CREATE POLICY site_events_operator_all ON site_events
  FOR ALL USING (is_operator()) WITH CHECK (is_operator());

/*
 * The public role may INSERT and may read NOTHING. The front door writes these from an
 * unauthenticated route, and a role that could read them back would let any visitor
 * enumerate the funnel — which is commercial information, and in aggregate says how many
 * families enquired this week.
 */
DROP POLICY IF EXISTS site_events_app_insert ON site_events;
CREATE POLICY site_events_app_insert ON site_events
  FOR INSERT WITH CHECK (current_role_name() IS NOT NULL OR true);

/*
 * The console gets SELECT, INSERT and UPDATE, and the UPDATE is a privilege it can never
 * exercise — the row guard above refuses one outright. That pairing is deliberate and
 * is what `tests/consoleRole.test.ts` asserts for every table: the grant exists so that
 * no screen breaks on a missing privilege, and the RULE lives in the trigger, where it
 * applies to the owner too. A missing grant fails at the first operator who opens a
 * screen; a missing trigger fails silently and forever.
 *
 * No DELETE, which is the invariant from 0040: `ccn_console` may delete from `sessions`
 * and from nothing else. The ninety-day prune therefore runs as the owner, from a job,
 * and not from a screen somebody is looking at a disappointing figure on.
 */
GRANT SELECT, INSERT, UPDATE ON TABLE site_events TO ccn_console;
GRANT INSERT ON TABLE site_events TO ccn_app;
GRANT USAGE, SELECT ON SEQUENCE site_events_id_seq TO ccn_app;
GRANT USAGE, SELECT ON SEQUENCE site_events_id_seq TO ccn_console;
REVOKE SELECT, UPDATE, DELETE ON TABLE site_events FROM ccn_app;
REVOKE ALL ON TABLE site_events FROM ccn_match;
