-- One version column answered for four documents, and three of the four answers were
-- wrong whenever the texts diverged.
--
-- `disclosures.statutory_version` is a single `text` with a column DEFAULT of 'v1'. The
-- client portal renders four documents off each disclosure row — the oral disclosure,
-- the § 1812.5095(f) written statement, the § 1812.533(b)(4) residence disclosure and
-- the complaint contacts — and prints "{citation} · version {version}" under each, from
-- that one column.
--
-- The four texts carry independent versions, and today they differ: the two reproduced
-- statutes are at '1' and the two counsel drafts are at '0'. So the screen whose purpose
-- is a compliance record the household can check was labelling three of four documents
-- with a version that was not theirs.
--
-- 0018 made the same observation about the same column from the other side — that
-- `statutory_version` is "a column DEFAULT rather than the version actually used" — and
-- fixed it for the written statement by referencing the document that was sent. This is
-- the rest of it: a map from document to the version in force when the disclosure was
-- made.
--
-- WHAT THIS RECORDS, PRECISELY. The versions in force at the moment of the spoken
-- disclosure, written at INSERT and immutable. Not the version at each later delivery —
-- the written statement goes out within three California business days and the residence
-- disclosure before care begins, and a text changing inside those windows is possible.
--
-- That is the honest limit and it is a small one: a statutory text changes only when
-- counsel approves new wording, which is an event that would require the household to be
-- re-disclosed to rather than quietly handed a different version. Recording what was in
-- force when the disclosure was given is the fact the record needs; recording four
-- separate delivery-time versions would need four more settable columns in a guard built
-- to refuse exactly that.
--
-- `statutory_version` STAYS. It is what 0004 wrote and what every existing row has, and
-- the portal falls back to it for a row with no map. Removing it would rewrite history
-- to look as though this had always been recorded properly.

ALTER TABLE disclosures
  ADD COLUMN statutory_versions jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN disclosures.statutory_versions IS
  'Document key to the version of that text in force when this disclosure was given, '
  'e.g. {"oral":"1","written":"1","nurses_registry":"0","complaints":"0"}. Written at '
  'insert and immutable: it is outside disclosure_guard''s allow-list. Empty for rows '
  'that predate migration 0038, and the portal falls back to statutory_version there.';

-- A jsonb object, not an array and not a scalar. A list would lose which version belongs
-- to which document, which is the whole defect.
ALTER TABLE disclosures
  ADD CONSTRAINT disclosures_statutory_versions_is_an_object
    CHECK (jsonb_typeof(statutory_versions) = 'object') NOT VALID;

-- Nothing is added to `disclosure_guard`'s `settable` list, so the column is immutable
-- from the moment the row is written — 0018 inverted that guard into an allow-list for
-- exactly this reason, and a version record that can be rewritten afterwards is not a
-- record of which wording somebody received.
