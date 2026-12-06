/**
 * The ordering physician cannot be cleared out from under a live nursing case.
 *
 * § 1812.524 is the reason a private duty nursing case can reach `referred` at all: a
 * licensed physician ordered the care. Emptying the name afterwards leaves a case running
 * that could not have been referred — a nurse in somebody's house and no order behind
 * her. `REG recordHouseholdFacts` has refused it since Block B; migration 0044 is the
 * same question asked by the schema, so anything writing `households` another way is
 * refused too.
 *
 * THE ASSERTION THAT MATTERS is the third one. The guard first proposed for this was
 * keyed on the care type, `SKILLED`. Chapter 7 attaches to the person REFERRED, so a
 * live case with an RN in the house and `companion` on the file would have passed it —
 * and that is exactly the case § 1812.524 covers.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { insertReferral, providerIdByName, seededDb } from '../src/testing/db';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

let n = 0;
async function household(physician: string | null = 'Dr Ordering'): Promise<string> {
  n += 1;
  const [h] = await db.query<{ id: string }>(
    `INSERT INTO households (display_name, dm_name, cr_area, cr_name, cr_address,
                             physician_name)
     VALUES ($1, $2, 'Beverly Hills', $3, '1 Order Way, Beverly Hills, CA', $4)
     RETURNING id`,
    [`Physician Family ${n}`, `DM ${n}`, `CR ${n}`, physician],
  );
  return h!.id;
}

/*
 * `referred` rather than `active` for the live cases below. Reaching `active` needs a
 * disclosure and a referral on the case (I3), and `ended` needs an end reason — both
 * refused on a bare INSERT, which is the schema being stricter than this test needs.
 * `referred` is live for the guard's purposes and is the status § 1812.524 gates.
 */
async function caseFor(
  householdId: string, care: string, status: string,
): Promise<string> {
  const [c] = await db.query<{ id: string }>(
    `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
     VALUES ($1, $2::case_status, $3::care_type,
             (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
     RETURNING id`,
    [householdId, status, care],
  );
  return c!.id;
}

const clear = (h: string) =>
  db.query(`UPDATE households SET physician_name = NULL WHERE id = $1`, [h]);

describe('clearing it is refused under a live nursing case', () => {
  it('refuses when the care type itself is in Chapter 7', async () => {
    const h = await household();
    await caseFor(h, 'skilled_nursing', 'referred');
    await expect(clear(h)).rejects.toThrow(/ordering physician was on the record/);
  });

  it('refuses a name emptied to spaces, which is how a form posts it', async () => {
    const h = await household();
    await caseFor(h, 'skilled_nursing', 'referred');
    await expect(db.query(
      `UPDATE households SET physician_name = '   ' WHERE id = $1`, [h],
    )).rejects.toThrow(/ordering physician was on the record/);
  });

  it('refuses an RN on a case filed as companion', async () => {
    /*
     * THE CASE THE CARE-TYPE VERSION WOULD HAVE MISSED. Chapter 7 attaches to the person
     * referred: an RN sent to a household is a private duty nurse whatever the case was
     * filed under, and § 1812.524 wanted the physician before she could be sent. The
     * guard calls the database's own `chapter_7_applies(provider_type, care_type)` over
     * the referrals on each live case rather than looking at `care` alone.
     */
    const h = await household();
    const caseId = await caseFor(h, 'companion', 'referred');
    const providerId = await providerIdByName(db, 'Rosalind Pham'); // an RN
    await insertReferral(db, { caseId, providerId, nurseDisclosureDelivered: true });

    await expect(clear(h)).rejects.toThrow(/ordering physician was on the record/);
  });

  it('names the household, so the refusal can be traced to a record', async () => {
    const h = await household();
    await caseFor(h, 'skilled_nursing', 'referred');
    await expect(clear(h)).rejects.toThrow(new RegExp(`household ${h} has a live`));
  });
});

describe('and everything else is left alone', () => {
  it('allows a correction, which is what an operator actually needs', async () => {
    // The point is not that the field is frozen. A misspelled physician must be fixable.
    const h = await household();
    await caseFor(h, 'skilled_nursing', 'referred');
    await expect(db.query(
      `UPDATE households SET physician_name = 'Dr Corrected' WHERE id = $1`, [h],
    )).resolves.toBeTruthy();
    const [row] = await db.query<{ physician_name: string }>(
      `SELECT physician_name FROM households WHERE id = $1`, [h]);
    expect(row!.physician_name).toBe('Dr Corrected');
  });

  it('allows a name to be added where there was none', async () => {
    // An enquiry becomes a household long before anybody asks for a physician, so the
    // guard cannot require one to exist — only refuse emptying one that does.
    const h = await household(null);
    // `matching`, because a skilled case cannot BE referred without a physician —
    // `assert_physician_for_skilled` refuses that, which is the other half of this rule.
    await caseFor(h, 'skilled_nursing', 'matching');
    await expect(db.query(
      `UPDATE households SET physician_name = 'Dr Later' WHERE id = $1`, [h],
    )).resolves.toBeTruthy();
  });

  it('allows clearing it when no case is live', async () => {
    const h = await household();
    // `matching` is a case that exists and is not live. `ended` would need an end
    // reason, which the CHECK on that status requires and this test does not need.
    await caseFor(h, 'skilled_nursing', 'matching');
    await expect(clear(h)).resolves.toBeTruthy();
  });

  it('allows clearing it when the live case is not in Chapter 7', async () => {
    const h = await household();
    const caseId = await caseFor(h, 'companion', 'referred');
    const providerId = await providerIdByName(db, 'Esperanza Cruz'); // an HCA
    await insertReferral(db, { caseId, providerId });
    await expect(clear(h)).resolves.toBeTruthy();
  });

  it('ignores a soft-deleted case', async () => {
    const h = await household();
    const caseId = await caseFor(h, 'skilled_nursing', 'referred');
    await db.query(`UPDATE cases SET deleted_at = now() WHERE id = $1`, [caseId]);
    await expect(clear(h)).resolves.toBeTruthy();
  });

  it('leaves other columns on households alone', async () => {
    // `BEFORE UPDATE OF physician_name`, so every other edit to a nursing household —
    // the access notes, the decision maker's phone — is untouched by this.
    const h = await household();
    await caseFor(h, 'skilled_nursing', 'referred');
    await expect(db.query(
      `UPDATE households SET cr_access_notes = 'Side gate' WHERE id = $1`, [h],
    )).resolves.toBeTruthy();
  });
});

describe('the predicate is the database\'s own', () => {
  it('answers for a household with no case at all', async () => {
    const h = await household();
    const [row] = await db.query<{ live: boolean }>(
      `SELECT household_has_live_chapter_7_case($1) AS live`, [h]);
    expect(row!.live).toBe(false);
    await expect(clear(h)).resolves.toBeTruthy();
  });

  it('agrees with chapter_7_applies about an RN on a companion case', async () => {
    // The two are the same question, and this says so rather than assuming it: if 0029's
    // predicate ever changes, the guard changes with it instead of drifting.
    const [row] = await db.query<{ rn: boolean; hca: boolean }>(
      `SELECT chapter_7_applies('RN', 'companion') AS rn,
              chapter_7_applies('HCA', 'companion') AS hca`);
    expect(row!.rn).toBe(true);
    expect(row!.hca).toBe(false);
  });
});

describe('the three statements that used to walk around it', () => {
  /*
   * FOUND BY REVIEW, REPRODUCED BEFORE IT WAS FIXED. 0044 asks whether a household has a
   * LIVE Chapter 7 case, and 0013's `trg_physician_skilled` re-asks for the physician
   * only on a status or care transition. Neither covers the moment a case becomes live
   * again, so this sequence was accepted in full:
   *
   *   clear physician      -> refused, correctly
   *   soft-delete the case -> accepted
   *   clear physician      -> accepted, because the case is out of scope
   *   restore the case      -> accepted, because a restore is not a transition
   *
   * End state: a referred, skilled case with no ordering physician — § 1812.524 broken by
   * three statements the console legitimately issues. Migration 0046 makes a restore and
   * a reparent transitions, so the last statement is where it stops.
   */
  it('refuses to restore a case whose physician was cleared while it was deleted',
    async () => {
    const h = await household();
    const c = await caseFor(h, 'post_surgical', 'referred');

    await expect(clear(h)).rejects.toThrow(/ordering physician was on the record/);
    await db.query(`UPDATE cases SET deleted_at = now() WHERE id = $1`, [c]);
    await clear(h);

    await expect(db.query(`UPDATE cases SET deleted_at = NULL WHERE id = $1`, [c]))
      .rejects.toThrow(/no ordering physician/);

    const [row] = await db.query<{ deleted_at: string | null }>(
      `SELECT deleted_at FROM cases WHERE id = $1`, [c]);
    expect(row!.deleted_at, 'the case stays deleted, which is the safe end of the two')
      .not.toBeNull();
  });

  it('refuses to move a case onto a household with no physician', async () => {
    // The same hole by the other route: park the case on another family, clear the name,
    // bring it back. Reparenting is not a status or care transition either.
    const h = await household();
    const other = await household(null);
    const c = await caseFor(h, 'skilled_nursing', 'referred');

    await expect(db.query(
      `UPDATE cases SET household_id = $2 WHERE id = $1`, [c, other],
    )).rejects.toThrow(/no ordering physician/);
  });

  it('still lets a legacy row without a physician be edited, which is why the guard '
    + 'tests transitions at all', async () => {
    /*
     * The reason 0013 refused to fire on every UPDATE, kept as an assertion so widening
     * the condition cannot quietly take it away: a case that is already live without a
     * physician — imported, or predating the rule — must stay editable, including in
     * order to add one. If this goes red, the fix locked exactly the rows it was written
     * to leave alone.
     */
    const h = await household(null);
    const c = await caseFor(h, 'companion', 'referred');
    await db.query(`UPDATE cases SET care = 'companion', fee_pct = 19 WHERE id = $1`, [c]);
    const [row] = await db.query<{ fee_pct: number }>(
      `SELECT fee_pct FROM cases WHERE id = $1`, [c]);
    expect(Number(row!.fee_pct)).toBe(19);
  });
});
