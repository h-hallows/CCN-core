-- 0063 — the audit trail's own index could never serve the audit trail.
--
-- `audit_log_entity_idx` (0001) is `(entity, entity_id, at DESC)`. The trail query on
-- `/audit?household=…` joins on `entity_id` ALONE:
--
--   FROM audit_log a JOIN span s ON s.id = a.entity_id ORDER BY a.at DESC, a.id
--
-- and the absence of a predicate on `a.entity` is deliberate — `actualEntity` and
-- `mislabelled` exist to find rows whose stored `entity` is WRONG, so constraining it
-- would hide exactly what the screen is looking for.
--
-- With `entity` leading and no equality on it, Postgres cannot use that index here. So
-- the § 3.8 screen — "who looked at this household", the one that has to stay fast or it
-- gets taken off the wall — was a sequential scan of `audit_log` plus a sort, on the one
-- table that grows with every console READ rather than every write.
--
-- PARTIAL, AND THE PREDICATE IS NOT AN OPTIMISATION. `assertIdBelongs` forbids an id on
-- a view entity, so a view row always carries `entity_id IS NULL` and can never match
-- this join. Those rows are a large fraction of the table — `today`, `compliance` and
-- `audit_log` itself are written on nearly every page view — so excluding them keeps the
-- index to the rows that are joinable at all.
--
-- `(entity_id, at DESC)` in that order so a nested loop over the handful of ids in
-- `span` gets each one's rows already sorted, and the ORDER BY is free.
CREATE INDEX IF NOT EXISTS audit_log_entity_id_idx
  ON audit_log (entity_id, at DESC)
  WHERE entity_id IS NOT NULL;

-- `audit_log_entity_idx` STAYS. It is not redundant: `integrity()`'s mislabel counts
-- query `entity = $1 AND entity_id IS NOT NULL`, which is exactly its prefix. Two
-- indexes for two predicates, which is the case where a second index earns its keep.
