/**
 * Web build spec § 11, nurses-registry block.
 *
 * These exist because of the correction in that spec's § 0: private duty nursing
 * referrals are governed by Civil Code Chapter 7, §§ 1812.524–1812.533, not by
 * § 1812.5095. Every obligation below has no domestic-worker equivalent.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { asClaims, expectRejection, seededDb } from '../src/testing/db';

let db: DbHandle;
let caseId: string;
let referralId: string;
let providerId: string;
/*
 * The disclosures the SEED wrote, captured before any test adds one.
 *
 * Needed because the fixtures below insert armed, undelivered disclosures of their
 * own, and a query over the whole table would find one of those and report that the
 * seed had produced it. Sabotaging the seed's delivery dates left this file green until
 * the set was pinned — the same shape of green as the block this file replaced.
 */
let seedDisclosureIds: string[];

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const [row] = await db.query<T>(sql, params);
  if (!row) throw new Error(`fixture query returned no rows: ${sql}`);
  return row;
}

beforeAll(async () => {
  db = await seededDb();
  const r = await one<{ id: string; case_id: string; provider_id: string }>(
    `SELECT id, case_id, provider_id FROM referrals LIMIT 1`);
  referralId = r.id;
  caseId = r.case_id;
  providerId = r.provider_id;
  seedDisclosureIds = (await db.query<{ id: string }>(`SELECT id FROM disclosures`))
    .map((d) => d.id);
});

describe('§ 1812.527 — the seven-day posting embargo', () => {
  it('rejects a schedule effective sooner than seven days after posting', async () => {
    await expectRejection(
      () => db.query(
        `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body, posted_at, effective_from)
         VALUES (99, 18, 'net 14', 'body', now(), (now() AT TIME ZONE 'America/Los_Angeles')::date + 6)`),
      /fee_schedule_seven_day_embargo|check constraint/i);
  });

  it('accepts one posted seven days ahead', async () => {
    const rows = await db.query(
      `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body, posted_at, effective_from)
       VALUES (1, 18, 'net 14', 'Maximum fee, covering all charges.', now(),
               (now() AT TIME ZONE 'America/Los_Angeles')::date + 7)
       RETURNING id`);
    expect(rows).toHaveLength(1);
  });

  it('records whether the schedule reached the nurse before the interview', async () => {
    const schedule = await one<{ id: string }>(`SELECT id FROM fee_schedules LIMIT 1`);
    const row = await one<{ before_interview: boolean }>(
      `INSERT INTO fee_schedule_deliveries
         (provider_id, schedule_id, delivered_at, delivered_by, before_interview)
       VALUES ($1, $2, now(), 'operator', true) RETURNING before_interview`,
      [providerId, schedule.id]);
    expect(row.before_interview).toBe(true);
  });
});

describe('§ 1812.528 — the licence is inspected, not just looked up', () => {
  it('refuses an RN licence with no inspection recorded', async () => {
    const other = await one<{ id: string }>(
      `SELECT id FROM providers WHERE type = 'RN' AND id <> $1 LIMIT 1`, [providerId]);
    // Soft delete, not DELETE: credential_events is append-only, and the unique index
    // over live rows is partial, so retiring the row is what makes room for a new one.
    await db.query(
      `UPDATE credentials SET deleted_at = now() WHERE provider_id = $1 AND type = 'rn_license'`,
      [other.id]);

    await expectRejection(
      () => db.query(
        `INSERT INTO credentials (provider_id, type, verified_on, verified_by, verification_source)
         VALUES ($1, 'rn_license', (now() AT TIME ZONE 'America/Los_Angeles')::date, 'operator', 'BRN license verification')`,
        [other.id]),
      /nurse_license_inspected|check constraint/i);
  });

  it('accepts one with the inspection and the expiry noted', async () => {
    const other = await one<{ id: string }>(
      `SELECT id FROM providers WHERE type = 'RN' AND id <> $1 LIMIT 1`, [providerId]);
    await db.query(
      `UPDATE credentials SET deleted_at = now()
        WHERE provider_id = $1 AND type = 'rn_license' AND deleted_at IS NULL`, [other.id]);
    const rows = await db.query(
      `INSERT INTO credentials
         (provider_id, type, verified_on, verified_by, verification_source,
          inspected_at, inspected_by, inspected_expiry_noted)
       VALUES ($1, 'rn_license', (now() AT TIME ZONE 'America/Los_Angeles')::date, 'operator', 'BRN license verification',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 'operator', (now() AT TIME ZONE 'America/Los_Angeles')::date + 400)
       RETURNING id`, [other.id]);
    expect(rows).toHaveLength(1);
  });

  it('leaves non-nurse credentials alone — the chapter does not reach them', async () => {
    const rows = await db.query(
      `INSERT INTO credentials (provider_id, type, verified_on, verified_by, verification_source)
       VALUES ($1, 'immunization', (now() AT TIME ZONE 'America/Los_Angeles')::date, 'operator', 'clinic record') RETURNING id`,
      [providerId]);
    expect(rows).toHaveLength(1);
  });
});

describe('§ 1812.529 — the assignment log is permanent', () => {
  /*
   * This used to insert a sheet of its own, which is how the table came to be tested
   * and never written: the test supplied the row the application did not. Migration
   * 0023 makes the sheet part of the referral, so the assertion is now that the
   * referral already has one and that nothing can file a second original for it.
   */
  it('a private duty nursing referral already carries its entry', async () => {
    const row = await one<{
      patient_name: string; patient_address: string; attending_physician: string;
      fee_basis: string;
    }>(`SELECT patient_name, patient_address, attending_physician, fee_basis
          FROM assignment_log WHERE referral_id = $1`, [referralId]);
    expect(row.patient_name.length).toBeGreaterThan(1);
    expect(row.patient_address).toMatch(/CA$/);
    expect(row.attending_physician).toMatch(/^Dr\./);
    expect(row.fee_basis).toMatch(/% of job cost/);
  });

  it('refuses a second original entry for the same referral', async () => {
    await expectRejection(
      () => db.query(
        `INSERT INTO assignment_log
           (case_id, referral_id, provider_id, order_received_at, patient_name,
            patient_address, attending_physician, service_from, fee_basis, recorded_by)
         VALUES ($1,$2,$3, now(), 'H. Abernathy', '100 Comstock Ave, Brentwood, CA',
                 'Dr. Lillian Okafor', now(), '18% of job cost', 'operator')`,
        [caseId, referralId, providerId]),
      /assignment_log_original_per_referral|duplicate key/i);
  });

  it('UPDATE raises — "no false entries" is easier to prove when nothing can be rewritten', async () => {
    await expectRejection(
      () => db.query(`UPDATE assignment_log SET patient_name = 'someone else'`),
      /append-only/i);
  });

  it('DELETE raises', async () => {
    await expectRejection(() => db.query(`DELETE FROM assignment_log`), /append-only/i);
  });

  it('a correction must say what it corrects', async () => {
    const prior = await one<{ id: string }>(`SELECT id FROM assignment_log LIMIT 1`);
    await expectRejection(
      () => db.query(
        `INSERT INTO assignment_log
           (case_id, referral_id, provider_id, order_received_at, patient_name,
            patient_address, attending_physician, service_from, fee_basis, recorded_by,
            corrects_id)
         VALUES ($1,$2,$3, now(), 'x', 'y', 'z', now(), 'f', 'operator', $4)`,
        [caseId, referralId, providerId, prior.id]),
      /correction_has_note|check constraint/i);
  });
});

describe('§ 1812.533(b)(4) — the disclosure that must precede care', () => {
  /*
   * This block used to be unable to fail. It read the newest disclosure on the case,
   * tried to UPDATE the flag on (which disclosure_guard refuses), and then wrapped the
   * assertion in `if (live.nurse_disclosure_required)` — a condition that was false for
   * every row in the database, because nothing in the system had ever set that column.
   * Two `.catch(() => undefined)` calls swallowed the rest. The suite was green and the
   * gate had never fired.
   *
   * Migration 0027 derives the flag from the referred provider's type at insert, so
   * the fixture below can arm a disclosure the way the product does: by naming a nurse.
   */
  async function armedCase(): Promise<{ caseId: string; disclosureId: string }> {
    const h = await one<{ id: string }>(
      // A physician of record: I11 refuses a skilled case reaching `referred` without
      // one, and this fixture's subject is the nurse gate, not that one.
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area,
                              physician_name)
       VALUES ('Gate fixture', 'Fixture DM', 'Daughter', 'Brentwood', 'Dr Fixture') RETURNING id`);
    const c = await one<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'skilled_nursing', 'routine', 'referred') RETURNING id`,
      [h.id]);
    const rn = await one<{ id: string }>(
      `SELECT id FROM providers WHERE type = 'RN' AND status = 'active' LIMIT 1`);
    const tl = await one<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'operator', 'fixture disclosure', $2) RETURNING id`,
      [c.id, rn.id]);
    const d = await one<{ id: string; nurse_disclosure_required: boolean }>(
      `INSERT INTO disclosures
         (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
          for_provider_id)
       VALUES ($1, $2, 'Fixture DM', 'operator', 'phone', (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, $3)
       RETURNING id, nurse_disclosure_required`,
      [c.id, tl.id, rn.id]);
    // The derivation, asserted rather than assumed. Nothing passed the flag.
    expect(d.nurse_disclosure_required).toBe(true);
    return { caseId: c.id, disclosureId: d.id };
  }

  it('arms itself from the referred provider, with nobody setting the flag', async () => {
    await armedCase();
  });

  it('leaves a non-nursing referral unarmed', async () => {
    const h = await one<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area)
       VALUES ('Unarmed fixture', 'Fixture DM', 'Son', 'Brentwood') RETURNING id`);
    const c = await one<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'companion', 'routine', 'referred') RETURNING id`, [h.id]);
    const comp = await one<{ id: string }>(
      `SELECT id FROM providers WHERE type = 'companion' LIMIT 1`);
    const tl = await one<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'operator', 'fixture disclosure', $2) RETURNING id`,
      [c.id, comp.id]);
    const d = await one<{ nurse_disclosure_required: boolean }>(
      `INSERT INTO disclosures
         (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
          for_provider_id)
       VALUES ($1, $2, 'Fixture DM', 'operator', 'phone', (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, $3)
       RETURNING nurse_disclosure_required`,
      [c.id, tl.id, comp.id]);
    expect(d.nurse_disclosure_required).toBe(false);
  });

  it('refuses the flag a caller supplies and derives it instead', async () => {
    const h = await one<{ id: string }>(
      // A physician of record: I11 refuses a skilled case reaching `referred` without
      // one, and this fixture's subject is the nurse gate, not that one.
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area,
                              physician_name)
       VALUES ('Supplied-flag fixture', 'Fixture DM', 'Spouse', 'Brentwood', 'Dr Fixture') RETURNING id`);
    const c = await one<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'skilled_nursing', 'routine', 'referred') RETURNING id`,
      [h.id]);
    const rn = await one<{ id: string }>(
      `SELECT id FROM providers WHERE type = 'RN' LIMIT 1`);
    const tl = await one<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'operator', 'fixture disclosure', $2) RETURNING id`,
      [c.id, rn.id]);
    // A caller asserting false over a nurse. The trigger overwrites it: the point of
    // deriving is that the gate does not depend on the insert remembering.
    const d = await one<{ nurse_disclosure_required: boolean }>(
      `INSERT INTO disclosures
         (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
          for_provider_id, nurse_disclosure_required)
       VALUES ($1, $2, 'Fixture DM', 'operator', 'phone', (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, $3, false)
       RETURNING nurse_disclosure_required`,
      [c.id, tl.id, rn.id]);
    expect(d.nurse_disclosure_required).toBe(true);
  });

  it('refuses a disclosure that does not name the provider it is about', async () => {
    const h = await one<{ id: string }>(
      // A physician of record: I11 refuses a skilled case reaching `referred` without
      // one, and this fixture's subject is the nurse gate, not that one.
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area,
                              physician_name)
       VALUES ('Nameless fixture', 'Fixture DM', 'Niece', 'Brentwood', 'Dr Fixture') RETURNING id`);
    const c = await one<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'skilled_nursing', 'routine', 'referred') RETURNING id`,
      [h.id]);
    const tl = await one<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body)
       VALUES ($1, 'disclosure', 'operator', 'fixture disclosure') RETURNING id`, [c.id]);
    await expectRejection(
      () => db.query(
        `INSERT INTO disclosures
           (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on)
         VALUES ($1, $2, 'Fixture DM', 'operator', 'phone', (now() AT TIME ZONE 'America/Los_Angeles')::date + 3)`,
        [c.id, tl.id]),
      /must name the provider/i);
  });

  it('blocks a nursing case from going active until it has gone out', async () => {
    const { caseId: armed, disclosureId } = await armedCase();

    await expectRejection(
      () => db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [armed]),
      /not yet delivered/i);

    await db.query(
      `UPDATE disclosures SET nurse_disclosure_sent_on =
                                (now() AT TIME ZONE 'America/Los_Angeles')::date,
                              nurse_disclosure_method = 'phone'
        WHERE id = $1`, [disclosureId]);

    /*
     * AND STILL REFUSED, as of migration 0047. § 1812.533(b)(4) has two sentences and
     * this test used to prove the first one only — record the residence disclosure and
     * the case went active, with the complaint contacts never provided. That second
     * sentence is the one with the deadline in it ("prior to the time they are under the
     * care of any nursing services personnel"), and
     * `disclosures.complaint_contacts_sent_on` had existed since 0004 with nothing
     * reading it.
     */
    await expectRejection(
      () => db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [armed]),
      /complaint contacts not yet provided/i);

    await db.query(
      `UPDATE disclosures SET complaint_contacts_sent_on =
                                (now() AT TIME ZONE 'America/Los_Angeles')::date
        WHERE id = $1`, [disclosureId]);

    await db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [armed]);
    const after = await one<{ status: string }>(
      `SELECT status FROM cases WHERE id = $1`, [armed]);
    expect(after.status).toBe('active');
  });

  it('refuses on the contacts alone, so the two sentences are two gates', async () => {
    /*
     * The complaint contacts delivered and the residence disclosure not. The operator
     * gets the message about the thing they have actually missed — three messages rather
     * than one, because an operator sent back to a screen they have already filled in
     * stops reading the message.
     */
    const { caseId, disclosureId } = await armedCase();
    await db.query(
      `UPDATE disclosures SET complaint_contacts_sent_on =
                                (now() AT TIME ZONE 'America/Los_Angeles')::date
        WHERE id = $1`, [disclosureId]);
    await expectRejection(
      () => db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [caseId]),
      /not yet delivered/i);
  });

  it('has an armed, undelivered nursing disclosure in the seed for it to refuse', async () => {
    const [row] = await db.query<{ id: string; status: string }>(
      `SELECT c.id, c.status FROM disclosures d
         JOIN cases c ON c.id = d.case_id
        WHERE d.id = ANY($1::uuid[])
          AND d.nurse_disclosure_required AND d.nurse_disclosure_sent_on IS NULL
        LIMIT 1`, [seedDisclosureIds]);
    // Without one, the gate is armed against nothing and the next person to read a
    // green suite learns nothing from it.
    expect(row, 'the seed must leave one nursing disclosure outstanding').toBeTruthy();
    await expectRejection(
      () => db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [row!.id]),
      /not yet delivered/i);
  });

  it('the delivery date is settable once and then immutable', async () => {
    // Scoped to a row that has not had one recorded. `LIMIT 1` over the whole table
    // picked an arbitrary row, which was fine while nothing else in the file wrote a
    // delivery date and silently wrong the moment something did.
    const d = await one<{ id: string }>(
      `SELECT id FROM disclosures WHERE nurse_disclosure_sent_on IS NULL LIMIT 1`);
    await db.query(
      `UPDATE disclosures SET nurse_disclosure_sent_on = (now() AT TIME ZONE 'America/Los_Angeles')::date WHERE id = $1`, [d.id]);
    await expectRejection(
      () => db.query(
        `UPDATE disclosures SET nurse_disclosure_sent_on = (now() AT TIME ZONE 'America/Los_Angeles')::date - 5 WHERE id = $1`, [d.id]),
      /already been recorded/i);
  });

  it('the requirement flag itself cannot be flipped off after the fact', async () => {
    const d = await one<{ id: string }>(
      `SELECT id FROM disclosures WHERE nurse_disclosure_required LIMIT 1`);
    await expectRejection(
      () => db.query(
        `UPDATE disclosures SET nurse_disclosure_required = NOT nurse_disclosure_required
          WHERE id = $1`, [d.id]),
      /immutable/i);
  });
});

/*
 * THE MONEY SWEEP, AND WHY IT IS ONE SWEEP NOW.
 *
 * § 1812.530 (no charge to the nurse) and § 1812.531 (no fee split with a physician,
 * surgeon, hospital or their agents) were two tests matching nine substrings between
 * them, and migration 0012 claims "a test asserts the absence across the whole schema".
 * A reviewer created `partner_payouts (partner_payment_cents, physician_fee_cents,
 * finders_bonus_cents, honorarium_cents)` against the migrated schema and all nine
 * patterns, plus I6's three, returned nothing. Not one of the parties § 1812.531 names
 * appeared in any pattern.
 *
 * TWO LISTS, because the parties cannot simply be banned: `households.physician_name` is
 * the § 1812.524 ordering physician and must exist. So a column is a violation if its
 * name carries a MONEY word outright, or if it names a PARTY and a money SHAPE together.
 * `cases.fee_pct` — the household's fee, which is lawful and required by
 * § 1812.533(b)(1) — carries neither.
 */
const MONEY_WORDS = [
  'commission', 'rebate', 'kickback', 'reward', 'fee_split', 'split_fee', 'revshare',
  'rev_share', 'finder', 'bonus', 'honorarium', 'payout', 'remuneration', 'gratuity',
  'incentive', 'referral_fee', 'provider_fee', 'registration_fee', 'provider_charge',
  'provider_pay', 'deduction', 'withhold',
];
const PARTIES = ['physician', 'surgeon', 'hospital', 'partner', 'referrer', 'agent'];
const MONEY_SHAPES = ['fee', 'amount', 'cents', 'paid', 'payment', 'compensation',
  'pct', 'percent', 'share', 'cut', 'owed'];

const moneyColumnQuery = `
  SELECT table_name, column_name FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND (
       (${MONEY_WORDS.map((w) => `column_name LIKE '%${w}%'`).join(' OR ')})
       OR (
         (${PARTIES.map((p) => `column_name LIKE '%${p}%'`).join(' OR ')})
         AND
         (${MONEY_SHAPES.map((s) => `column_name LIKE '%${s}%'`).join(' OR ')})
       )
     )`;

describe('§§ 1812.530 and 1812.531 — nobody is paid for a referral', () => {
  it('I6.no-referral-payment: no column anywhere could hold a provider-side fee or a split', async () => {
    const rows = await db.query<{ table_name: string; column_name: string }>(moneyColumnQuery);
    expect(rows.map((r) => `${r.table_name}.${r.column_name}`),
      'a column that could hold compensation to a nurse, a physician, a surgeon, a '
      + 'hospital or their agents is a question for counsel. §§ 1812.530 and 1812.531 '
      + 'are not defaults to be configured.').toEqual([]);
  });

  it('and the sweep catches the four columns the old patterns let through', async () => {
    /*
     * Planted, with the exact names a reviewer used to show the gate was describing
     * nothing. Created, caught, dropped.
     */
    await db.query(`CREATE TABLE sweep_probe (
      id int, partner_payment_cents int, physician_fee_cents int,
      finders_bonus_cents int, honorarium_cents int,
      physician_name text, fee_pct numeric)`);
    try {
      const rows = await db.query<{ column_name: string }>(moneyColumnQuery);
      const caught = rows.map((r) => r.column_name).sort();
      expect(caught).toEqual([
        'finders_bonus_cents', 'honorarium_cents', 'partner_payment_cents',
        'physician_fee_cents',
      ]);
      // And the two lawful columns beside them are NOT caught, which is the half that
      // keeps this from being a sweep nobody can live with: the ordering physician's
      // name is required by § 1812.524, and the household's fee percentage by
      // § 1812.533(b)(1).
      expect(caught).not.toContain('physician_name');
      expect(caught).not.toContain('fee_pct');
    } finally {
      await db.query(`DROP TABLE sweep_probe`);
    }
    expect(await db.query(moneyColumnQuery)).toEqual([]);
  });
});

/**
 * The gate that said it failed closed. Migration 0036.
 *
 * 0013 wrote, twice, that `assert_nurse_disclosure` "fails CLOSED when the caller cannot
 * read `disclosures`". The mechanism was `coalesce(outstanding, true)` around a
 * `SELECT EXISTS (...) INTO outstanding` — and `EXISTS` is false for no matching rows
 * and false for no VISIBLE rows. It cannot be NULL, so the coalesce never changed an
 * answer, and a caller who could not read the table got "nothing outstanding".
 *
 * The sibling it claimed to match is genuinely closed by a different shape:
 * `assert_physician_for_skilled` uses a scalar `SELECT ... INTO`, and a row filtered away
 * leaves the variable NULL. It did not matter until 0027 armed the flag, because the gate
 * could not fire at all. Now it can.
 */
describe('§ 1812.533(b)(4) — the gate fails closed, as its comment claims', () => {
  it('refuses a case that has no disclosures at all', async () => {
    /*
     * The empty-set case, which is what `bool_or` returning NULL means and what `EXISTS`
     * returning false hid. A case with no disclosure has never been referred to anybody
     * — I3 makes the disclosure the precondition — so `active` is not a state it can
     * reach, and before this it reached it silently.
     */
    const h = await one<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area,
                               physician_name)
       VALUES ('No disclosure at all', 'Fixture DM', 'Son', 'Brentwood', 'Dr Fixture')
       RETURNING id`);
    const c = await one<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'companion', 'routine', 'matching') RETURNING id`, [h.id]);

    // Its own message. The first version of this refused under "nurses' registry
    // disclosure not yet delivered", which is a statement about an obligation nobody on
    // this case is owed — the case has no disclosures, not an undelivered one.
    await expectRejection(
      () => db.query(`UPDATE cases SET status = 'active' WHERE id = $1`, [c.id]),
      /no disclosure has been recorded on it/i);
  });

  it('runs as the owner, so visibility is not part of the answer', async () => {
    // SECURITY DEFINER. Asserted off the catalogue rather than inferred: the whole point
    // is that the gate's answer does not depend on who is asking, and the previous
    // version's answer did.
    const [fn] = await db.query<{ prosecdef: boolean; config: string[] | null }>(
      `SELECT p.prosecdef, p.proconfig AS config
         FROM pg_proc p WHERE p.proname = 'assert_nurse_disclosure'`);
    expect(fn!.prosecdef, 'assert_nurse_disclosure is not SECURITY DEFINER').toBe(true);
    // And with a fixed search_path, which is what makes SECURITY DEFINER safe rather
    // than a way of handing the owner's rights to a caller who controls the path.
    expect(String(fn!.config ?? ''), 'SECURITY DEFINER with no search_path')
      .toContain('search_path');
  });

  it('closes when the disclosures on a case cannot be seen', async () => {
    /*
     * Driven by hiding the rows. A household may read `disclosures` on its own cases
     * (0003) and a provider may not at all, so a case transition attempted from a role
     * with no sight of the table is the realistic shape — and under the old EXISTS it
     * would have found "nothing outstanding" and opened.
     *
     * The transition itself is refused to a provider by `cases` policy, so the proof
     * here is of the function rather than the trigger: called directly, with the rows
     * invisible, it must still see them.
     */
    const [row] = await asClaims(db, { ccn_role: 'provider' }, (tx) =>
      tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM disclosures`));
    expect(row!.n, 'the fixture role can read disclosures, so this proves nothing')
      .toBe('0');

    const armed = await one<{ case_id: string }>(
      `SELECT case_id FROM disclosures
        WHERE nurse_disclosure_required AND nurse_disclosure_sent_on IS NULL LIMIT 1`);
    const [seen] = await asClaims(db, { ccn_role: 'provider' }, (tx) =>
      tx.query<{ outstanding: boolean | null }>(
        `SELECT bool_or(d.nurse_disclosure_required
                        AND d.nurse_disclosure_sent_on IS NULL) AS outstanding
           FROM disclosures d WHERE d.case_id = $1`, [armed.case_id]));
    // What the caller sees: nothing, so NULL — which the gate reads as "refuse".
    expect(seen!.outstanding, 'the invisible case now reads as a definite false').toBeNull();
  });
});
