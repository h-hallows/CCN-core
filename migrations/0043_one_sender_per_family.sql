-- Two columns answer "which partner sent this family", and nothing stopped them
-- disagreeing.
--
-- WHY THERE ARE TWO, because the obvious fix is to drop one and it does not work.
-- `inquiries.partner_id` is what GRANTS: `partner_referrals()` selects
-- `WHERE i.partner_id = current_partner()` and nothing else, so that column alone decides
-- who may read a referral and, past the consent gate, its outcome.
-- `households.partner_id` is the DURABLE one: it outlives an enquiry leaving the queue,
-- and it is the only attribution a household reached any other way — a partner who rang
-- rather than filling in a form — can have at all. Deriving the household's from the
-- enquiry fails because a household can exist with no enquiry behind it; the seed has
-- three.
--
-- So they must both exist, and until now the best this product could do was notice:
-- `REG lib/queries/partners.ts attributionDisagreements()` reports both directions on
-- /partners. Every write path in the console sets the pair together in one transaction
-- and refuses a conflicting attach, which means anything that read finds was written
-- from outside it — the public platform, the seed, or somebody's psql. That is exactly
-- the case a test over our own writes cannot catch, and it is why this belongs in the
-- schema.
--
-- The SQL below was reasoned out in the doc comment above that function, in the other
-- repository, so that it could be lifted into a migration rather than described. This is
-- the lift.
--
-- DEFERRED IS LOAD-BEARING. `convertInquiry` inserts the household and updates the
-- enquiry afterwards, so a transaction legitimately disagrees with itself in the middle.
-- An immediate trigger would reject the correct sequence. Judged at commit, both orders
-- pass and no disagreement survives one.
--
-- WHAT THIS DOES NOT DO: resolve the disagreements already in a database. The backfill
-- below only fills a household key from its enquiry, which grants nobody anything
-- because the enquiry's key is what grants. The reverse — copying a household's key onto
-- an enquiry that has none — would hand a partner sight of a referral and its outcome
-- that nobody attached them to. That is an access grant, it belongs to an operator, and
-- `attributionDisagreements()` is the list they decide from. A row left disagreeing is
-- refused the next time something writes to it, which is the right moment to make
-- somebody choose.
-- ---------------------------------------------------------------------------

-- The safe half, before the triggers exist. On a fresh database it updates nothing — the
-- seed is internally consistent, checked — so this matters only for a database with
-- history, which is the only kind a backfill is for.
UPDATE households h
   SET partner_id = i.partner_id
  FROM inquiries i
 WHERE i.household_id = h.id
   AND h.partner_id IS NULL
   AND i.partner_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- One check, reached from either side.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_one_sender_per_family(h_id uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE bad record;
BEGIN
  -- An enquiry that has not been converted has no family to be consistent with.
  IF h_id IS NULL THEN RETURN; END IF;

  SELECT i.id AS inquiry_id, i.partner_id AS on_enquiry, h.partner_id AS on_household
    INTO bad
    FROM households h JOIN inquiries i ON i.household_id = h.id
   WHERE h.id = h_id
     AND h.deleted_at IS NULL
     AND i.partner_id IS DISTINCT FROM h.partner_id
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION
      'enquiry % was sent by %, household % by % — one sender, two columns',
      bad.inquiry_id, coalesce(bad.on_enquiry::text, 'nobody'),
      h_id, coalesce(bad.on_household::text, 'nobody')
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;

COMMENT ON FUNCTION assert_one_sender_per_family(uuid) IS
  'Refuses a family whose enquiry and household name different senders. Called from '
  'constraint triggers on both tables; see migration 0043.';

CREATE OR REPLACE FUNCTION inquiries_one_sender() RETURNS trigger AS $$
BEGIN
  PERFORM assert_one_sender_per_family(NEW.household_id);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION households_one_sender() RETURNS trigger AS $$
BEGIN
  PERFORM assert_one_sender_per_family(NEW.id);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- One per table, both deferred to commit.
-- ---------------------------------------------------------------------------
-- `OF partner_id, household_id` on the enquiry side: an enquiry joining a family is as
-- much a change of who sent that family as a change of partner is. `OF partner_id` on
-- the household side, because nothing else about a household can create a disagreement.
--
-- AFTER, and returning NULL: a constraint trigger's return value is ignored, and these
-- exist to refuse rather than to alter. They are declared AFTER so the row they check is
-- the row as written.
CREATE CONSTRAINT TRIGGER inquiries_one_sender_per_family
  AFTER INSERT OR UPDATE OF partner_id, household_id ON inquiries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION inquiries_one_sender();

CREATE CONSTRAINT TRIGGER households_one_sender_per_family
  AFTER INSERT OR UPDATE OF partner_id ON households
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION households_one_sender();
