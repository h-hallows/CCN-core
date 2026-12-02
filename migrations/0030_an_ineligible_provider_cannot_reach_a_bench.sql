-- I12 had no trigger. It was a convention held in two repositories.
--
-- `published_shortlist_items` is the bench: the rows a household sees and may request
-- from. Nothing on that table checked anything. The findings, one at a time:
--
--   * `providers.status = 'do_not_refer'` was read by NO SQL anywhere in this schema.
--     An operator marking somebody do-not-refer changed a column nothing consulted.
--   * `households.blocked_provider_ids` was read only in TypeScript. A household that
--     asked never to see somebody again was relying on the query layer remembering.
--   * The one backstop, `v_shortlist_items_client.appears_available` (0002), is
--     expired-only — a MISSING required credential passes it — and it is an advisory
--     column, so `SELECT *` carries it past any query that does not test it.
--
-- So the invariant with the strongest wording in INVARIANTS.md — "no override exists,
-- for any role" — was enforced by two call sites agreeing to call `eligibility()`. T06
-- found them disagreeing: `lib/portal.ts` passed `transports: false, status: 'active'`
-- as literals while `lib/pro.ts` passed the real values, so the same provider was
-- eligible on one surface and not the other.
--
-- THE MATRIX MOVES INTO SQL, as a function rather than a copied list. `REQUIRED` in
-- src/domain/credentials.ts stays the place the rule is decided — it is a diligence
-- rule, reviewed as code — and `required_credentials()` is its mirror, with a test that
-- calls both for every provider type and every value of `transports` and fails if they
-- differ by one entry.

-- ---------------------------------------------------------------------------
-- The credential matrix, in SQL.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION required_credentials(
  p_type provider_type, p_transports boolean
) RETURNS credential_type[]
LANGUAGE sql
IMMUTABLE
AS $$
  -- MUST AGREE WITH `REQUIRED` and `requiredFor` in src/domain/credentials.ts.
  -- tests/credentials.test.ts calls both over every type and both values of
  -- transports. Changing one without the other fails that test; changing neither and
  -- changing the statute is a different problem.
  SELECT CASE p_type
           WHEN 'RN'  THEN ARRAY['rn_license','tb_clearance','cpr_bls','live_scan']
           WHEN 'LVN' THEN ARRAY['lvn_license','tb_clearance','cpr_bls','live_scan']
           WHEN 'CNA' THEN ARRAY['cna_cert','tb_clearance','cpr_bls','live_scan']
           WHEN 'HCA' THEN ARRAY['hca_registry','tb_clearance','live_scan']
           WHEN 'companion' THEN ARRAY['live_scan','tb_clearance']
         END::credential_type[]
         -- § 3.3: driving a household's parent is a different risk from sitting with
         -- them. A provider who transports needs both of these on file.
         || CASE WHEN p_transports
                 THEN ARRAY['auto_insurance','drivers_license']::credential_type[]
                 ELSE ARRAY[]::credential_type[]
            END;
$$;

COMMENT ON FUNCTION required_credentials(provider_type, boolean) IS
  'The § 3.3 credential matrix. Mirrors REQUIRED and requiredFor() in '
  'src/domain/credentials.ts; tests/credentials.test.ts fails if they disagree.';

-- ---------------------------------------------------------------------------
-- Which required credentials a provider does not have today.
-- ---------------------------------------------------------------------------
--
-- Missing and expired together, because I12 does not distinguish them and neither does
-- `eligibility()`: a credential absent from the file and one that lapsed yesterday are
-- the same fact about whether this person may be put in front of a household.
--
-- Expiry is California's, not the server's. `current_date` on a managed Postgres is UTC,
-- which from late afternoon Pacific is already tomorrow — and at six in the morning
-- Pacific is still yesterday, so a clearance that lapsed overnight would read as live.

CREATE OR REPLACE FUNCTION lapsed_required_credentials(p_provider uuid)
RETURNS credential_type[]
LANGUAGE sql
STABLE
AS $$
  SELECT coalesce(array_agg(t ORDER BY t), ARRAY[]::credential_type[])
    FROM providers p,
         unnest(required_credentials(p.type, p.transports)) AS t
   WHERE p.id = p_provider
     AND NOT EXISTS (
       SELECT 1 FROM credentials c
        WHERE c.provider_id = p.id
          AND c.deleted_at IS NULL
          AND c.type = t
          -- A credential with no expiry date does not expire. credStatus() calls that
          -- 'none', not 'expired', and this has to agree with it.
          AND (c.expires_on IS NULL
               OR c.expires_on >= (now() AT TIME ZONE 'America/Los_Angeles')::date));
$$;

-- ---------------------------------------------------------------------------
-- The gate.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION assert_bench_eligible() RETURNS trigger AS $$
DECLARE
  prov    record;
  kase    uuid;
  blocked uuid[];
  lapsed  credential_type[];
BEGIN
  SELECT p.full_name, p.type, p.status, p.transports, p.deleted_at
    INTO prov
    FROM providers p WHERE p.id = NEW.provider_id;

  -- The foreign key guarantees the row exists, so an invisible one is RLS. Fails
  -- closed: a check that cannot see its input refuses.
  IF prov IS NULL THEN
    RAISE EXCEPTION
      'bench names provider %, which this connection cannot read', NEW.provider_id;
  END IF;

  IF prov.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION
      'I12: % has been removed from the registry and cannot be published to a bench',
      prov.full_name;
  END IF;

  -- The column no SQL in this schema had ever read.
  IF prov.status <> 'active' THEN
    RAISE EXCEPTION
      'I12: % is marked % and cannot be published to a household bench',
      prov.full_name, prov.status;
  END IF;

  SELECT s.case_id INTO kase
    FROM published_shortlists s WHERE s.id = NEW.shortlist_id;
  IF kase IS NULL THEN
    RAISE EXCEPTION
      'bench item names shortlist %, which this connection cannot read', NEW.shortlist_id;
  END IF;

  SELECT h.blocked_provider_ids INTO blocked
    FROM cases c JOIN households h ON h.id = c.household_id
   WHERE c.id = kase;
  IF blocked IS NULL THEN
    RAISE EXCEPTION
      'bench item is on case %, whose household this connection cannot read', kase;
  END IF;

  -- A household asking never to see somebody again was, until now, a TypeScript filter.
  IF NEW.provider_id = ANY(blocked) THEN
    RAISE EXCEPTION
      'I12: this household has asked not to be referred %', prov.full_name;
  END IF;

  lapsed := lapsed_required_credentials(NEW.provider_id);
  IF array_length(lapsed, 1) > 0 THEN
    RAISE EXCEPTION
      'I12: % cannot be published to a bench: % missing or expired',
      prov.full_name, array_to_string(lapsed, ', ');
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_bench_eligible
  BEFORE INSERT OR UPDATE ON published_shortlist_items
  FOR EACH ROW EXECUTE FUNCTION assert_bench_eligible();

-- ---------------------------------------------------------------------------
-- `transports` on the client view.
-- ---------------------------------------------------------------------------
--
-- T06: `lib/portal.ts` hardcoded `transports: false` when calling `eligibility()`
-- because the view did not expose it, so a provider who drives households with neither
-- auto insurance nor a licence on file passed the client portal's check. The column is
-- added here so the real value can be read; the trigger above is what actually refuses.
--
-- `status` was already selected via `p.type` and friends but `appears_available` folded
-- it into a boolean, which is why portal.ts could pass `status: 'active'` as a literal
-- and nothing noticed. Exposed plainly now, so a caller can pass what is true.
--
-- Dropped and recreated: Postgres will not add a column to the middle of a view, and
-- the two policies that reference it are on the underlying tables, not on the view.

DROP VIEW v_shortlist_items_client;

CREATE VIEW v_shortlist_items_client
WITH (security_invoker = true) AS
SELECT i.*, p.full_name, p.type, p.rate_hourly, p.specialties, p.languages,
       p.photo_url, p.photo_consent_on, p.restrictions,
       p.transports, p.status,
       -- Kept, and still advisory. The real check is trg_bench_eligible on the way in
       -- and eligibility() in the query layer; this stays so a query written in a hurry
       -- fails safe. It is now the weakest of three rather than the only one.
       (p.status = 'active' AND NOT EXISTS (
          SELECT 1 FROM credentials c
          WHERE c.provider_id = p.id
            AND c.deleted_at IS NULL
            AND c.expires_on IS NOT NULL
            AND c.expires_on < (now() AT TIME ZONE 'America/Los_Angeles')::date
       )) AS appears_available
FROM published_shortlist_items i
JOIN providers p ON p.id = i.provider_id
WHERE p.deleted_at IS NULL;
