/**
 * One sender per family, enforced at commit.
 *
 * `inquiries.partner_id` and `households.partner_id` both answer "which partner sent this
 * family", and both have to exist: the enquiry's key is what GRANTS a partner sight of a
 * referral (`partner_referrals()` selects on it alone), and the household's is the
 * DURABLE record that outlives the enquiry and is the only attribution a family reached
 * any other way can have. Until migration 0043 nothing stopped them disagreeing, and the
 * best the product could do was report it on /partners.
 *
 * The tests that matter here are the two shapes of correct write that a careless
 * constraint would have broken: a transaction that disagrees with itself in the MIDDLE
 * and agrees by the end, and a write to a family that has no enquiry at all.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';

let db: DbHandle;
let partnerA: string;
let partnerB: string;

beforeAll(async () => {
  db = await seededDb();
  const rows = await db.query<{ id: string }>(
    `SELECT id FROM referral_partners ORDER BY created_at, id LIMIT 2`);
  if (rows.length < 2) {
    const [p] = await db.query<{ id: string }>(
      `INSERT INTO referral_partners (name, kind) VALUES ('Sender B', 'hospital') RETURNING id`);
    partnerA = rows[0]!.id;
    partnerB = p!.id;
  } else {
    partnerA = rows[0]!.id;
    partnerB = rows[1]!.id;
  }
});

let n = 0;
async function household(partner: string | null): Promise<string> {
  n += 1;
  const [h] = await db.query<{ id: string }>(
    `INSERT INTO households (display_name, dm_name, cr_area, cr_name, partner_id)
     VALUES ($1, $2, 'Malibu', $3, $4) RETURNING id`,
    [`Sender Family ${n}`, `DM ${n}`, `CR ${n}`, partner],
  );
  return h!.id;
}

async function enquiry(householdId: string | null, partner: string | null): Promise<string> {
  n += 1;
  const [i] = await db.query<{ id: string }>(
    `INSERT INTO inquiries (name, phone, care_type, area, household_id, partner_id)
     VALUES ($1, '(310) 555-0101', 'companion', 'Malibu', $2, $3) RETURNING id`,
    [`Sender Enquiry ${n}`, householdId, partner],
  );
  return i!.id;
}

describe('the pair must agree', () => {
  it('accepts a family whose enquiry and household name the same sender', async () => {
    const h = await household(partnerA);
    await expect(enquiry(h, partnerA)).resolves.toBeTruthy();
  });

  it('accepts nobody on both sides', async () => {
    const h = await household(null);
    await expect(enquiry(h, null)).resolves.toBeTruthy();
  });

  it('refuses an enquiry that names a different sender from its household', async () => {
    const h = await household(partnerA);
    await expect(enquiry(h, partnerB)).rejects.toThrow(/one sender, two columns/);
  });

  it('refuses an enquiry that names a sender where the household names nobody', async () => {
    /*
     * The half that looks harmless. It is the one that loses the attribution the day the
     * enquiry row is deleted, and — the other way round — the one whose "fix" would be
     * an access grant: copying a household key onto an enquiry hands a partner sight of
     * a referral nobody attached them to.
     */
    const h = await household(null);
    await expect(enquiry(h, partnerA)).rejects.toThrow(/one sender, two columns/);
  });

  it('refuses a household whose sender is changed away from its enquiry', async () => {
    const h = await household(partnerA);
    await enquiry(h, partnerA);
    await expect(db.query(
      `UPDATE households SET partner_id = $2 WHERE id = $1`, [h, partnerB],
    )).rejects.toThrow(/one sender, two columns/);
  });

  it('names both sides in the message, so the operator can see which to keep', async () => {
    const h = await household(partnerA);
    await expect(enquiry(h, partnerB)).rejects.toThrow(
      new RegExp(`enquiry .* was sent by ${partnerB}, household ${h} by ${partnerA}`));
  });
});

describe('and the correct sequences still pass', () => {
  it('moves a family\'s sender one column at a time', async () => {
    /*
     * DEFERRED IS LOAD-BEARING, AND THIS IS THE TEST THAT SHOWS IT — after the first one
     * did not.
     *
     * The obvious case to write was `convertInquiry`'s: insert the household, then point
     * the enquiry at it. That passes with an IMMEDIATE trigger too, and sabotaging the
     * migration to `INITIALLY IMMEDIATE` failed nothing — because in that order the
     * disagreement never exists as a visible state. The household is inserted before any
     * enquiry references it, so the join finds nothing to compare.
     *
     * This is the order that distinguishes them: an operator moving a family from one
     * sender to the other has to write two columns, and whichever goes first leaves the
     * pair disagreeing until the second lands. Immediate refuses that at the end of the
     * first statement. Deferred judges it at commit, where it is consistent.
     */
    const h = await household(partnerA);
    await enquiry(h, partnerA);
    await expect(db.transaction(async (tx) => {
      await tx.query(`UPDATE inquiries SET partner_id = $2 WHERE household_id = $1`,
        [h, partnerB]);
      // Here the enquiry says B and the household still says A.
      await tx.query(`UPDATE households SET partner_id = $2 WHERE id = $1`, [h, partnerB]);
      return h;
    })).resolves.toBe(h);

    const [after] = await db.query<{ on_enquiry: string; on_household: string }>(
      `SELECT i.partner_id::text AS on_enquiry, h.partner_id::text AS on_household
         FROM households h JOIN inquiries i ON i.household_id = h.id WHERE h.id = $1`, [h]);
    expect(after!.on_enquiry).toBe(partnerB);
    expect(after!.on_household).toBe(partnerB);
  });

  it('accepts the conversion sequence as well', async () => {
    /*
     * `convertInquiry`'s order, kept because it is the one the product actually runs
     * even though it passes either way: household first, enquiry second.
     */
    const inquiryId = await enquiry(null, null);
    await expect(db.transaction(async (tx) => {
      const [h] = await tx.query<{ id: string }>(
        `INSERT INTO households (display_name, dm_name, cr_area, cr_name, partner_id)
         VALUES ('Converted Family', 'Converted DM', 'Malibu', 'Converted CR', $1)
         RETURNING id`, [partnerA]);
      // Mid-transaction the two disagree: the household says partnerA, the enquiry nobody.
      await tx.query(
        `UPDATE inquiries SET household_id = $2, partner_id = $1 WHERE id = $3`,
        [partnerA, h!.id, inquiryId]);
      return h!.id;
    })).resolves.toBeTruthy();
  });

  it('refuses a transaction that still disagrees at commit', async () => {
    // The other side of deferral: putting it off is not waiving it.
    const inquiryId = await enquiry(null, null);
    await expect(db.transaction(async (tx) => {
      const [h] = await tx.query<{ id: string }>(
        `INSERT INTO households (display_name, dm_name, cr_area, cr_name, partner_id)
         VALUES ('Unresolved Family', 'Unresolved DM', 'Malibu', 'Unresolved CR', $1)
         RETURNING id`, [partnerA]);
      await tx.query(`UPDATE inquiries SET household_id = $1 WHERE id = $2`,
        [h!.id, inquiryId]);
      return h!.id;
    })).rejects.toThrow(/one sender, two columns/);
  });

  it('leaves a family with no enquiry alone', async () => {
    // A household can exist with no enquiry behind it — the seed has three — and that
    // attribution has nowhere else to live, so it must not be constrained by one.
    await expect(household(partnerA)).resolves.toBeTruthy();
  });

  it('leaves an unconverted enquiry alone', async () => {
    await expect(enquiry(null, partnerA)).resolves.toBeTruthy();
  });

  it('stops constraining a household once it is soft-deleted', async () => {
    // Deleted families are not records anybody acts on, and a disagreement frozen into
    // one should not block tidying it up.
    const h = await household(partnerA);
    await enquiry(h, partnerA);
    await db.query(`UPDATE households SET deleted_at = now() WHERE id = $1`, [h]);
    await expect(db.query(
      `UPDATE inquiries SET partner_id = $2 WHERE household_id = $1`, [h, partnerB],
    )).resolves.toBeTruthy();
  });
});

describe('the seed agrees with itself', () => {
  it('has no disagreement for the backfill to find', async () => {
    /*
     * Which is why migration 0043's backfill updates nothing on a fresh database. Worth
     * asserting: if the seed ever starts disagreeing, every test file in both
     * applications fails at `seededDb()` with a constraint violation, and this says why.
     */
    const [bad] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM households h JOIN inquiries i ON i.household_id = h.id
        WHERE h.deleted_at IS NULL AND i.partner_id IS DISTINCT FROM h.partner_id`);
    expect(bad!.n).toBe(0);
  });
});

describe('the soft delete is not a way around it', () => {
  /*
   * FOUND BY REVIEW, REPRODUCED BEFORE IT WAS FIXED. The function filters on
   * `h.deleted_at IS NULL`, and the constraint trigger was `AFTER INSERT OR UPDATE OF
   * partner_id` — so the statement that changes only `deleted_at` never fired it:
   *
   *   re-attach to a second sender -> refused, correctly
   *   soft-delete the family       -> accepted
   *   re-attach to a second sender -> accepted, the family is filtered out
   *   restore the family           -> accepted, deleted_at is not in the column list
   *
   * End state: a live family whose enquiry says one sender and whose household says
   * another — what this migration exists to make impossible, in three statements the
   * console legitimately issues. 0046 adds `deleted_at` to the column list, so the
   * restore is judged.
   */
  it('refuses to restore a family re-attached while it was deleted', async () => {
    const h = await household(partnerA);
    await enquiry(h, partnerA);

    await expect(db.query(
      `UPDATE households SET partner_id = $2 WHERE id = $1`, [h, partnerB],
    )).rejects.toThrow(/one sender, two columns/);

    await db.query(`UPDATE households SET deleted_at = now() WHERE id = $1`, [h]);
    await db.query(`UPDATE households SET partner_id = $2 WHERE id = $1`, [h, partnerB]);

    await expect(db.query(`UPDATE households SET deleted_at = NULL WHERE id = $1`, [h]))
      .rejects.toThrow(/one sender, two columns/);
  });

  it('still lets a family that agrees be deleted and restored', async () => {
    // The permissive half, so that adding `deleted_at` to the trigger cannot have made
    // an ordinary soft delete and restore impossible.
    const h = await household(partnerA);
    await enquiry(h, partnerA);
    await db.query(`UPDATE households SET deleted_at = now() WHERE id = $1`, [h]);
    await expect(db.query(`UPDATE households SET deleted_at = NULL WHERE id = $1`, [h]))
      .resolves.toBeTruthy();
  });
});
