/**
 * Migration 0002 — architecture spec § 3.
 *
 * The rule this file exists for: a `shortlist_requests` row is a request and nothing
 * more. No trigger, job or route may turn it into a referral. Only the console's
 * disclosure transaction does that.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { caseIdWhere, expectRejection, providerIdByName, seededDb } from '../src/testing/db';

let db: DbHandle;
let caseId: string;
let providerId: string;
let userId: string;
let shortlistId: string;

beforeAll(async () => {
  db = await seededDb();
  caseId = await caseIdWhere(db, `c.status = 'active'`);
  providerId = await providerIdByName(db, 'Imelda Santoyo');

  const [user] = await db.query<{ id: string }>(
    `INSERT INTO users (email, display_name, role)
     VALUES ('household@example.com', 'Household member', 'household')
     ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`,
  );
  userId = user!.id;

  const [list] = await db.query<{ id: string }>(
    `INSERT INTO published_shortlists (case_id, published_by, note)
     VALUES ($1, 'operator', 'Three people we would send') RETURNING id`,
    [caseId],
  );
  shortlistId = list!.id;

  await db.query(
    `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
     VALUES ($1, $2, 1)`,
    [shortlistId, providerId],
  );
});

describe('§ 3.1 a request is a request, not a referral', () => {
  it('records a pending request with no referral attached', async () => {
    const [row] = await db.query<{ status: string; referral_id: string | null }>(
      `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by, note)
       VALUES ($1, $2, $3, 'Could we meet her?')
       RETURNING status, referral_id`,
      [shortlistId, providerId, userId],
    );
    expect(row!.status).toBe('pending');
    expect(row!.referral_id).toBeNull();
  });

  it('creates no referral as a side effect — the whole point of the rule', async () => {
    // 0019 allows one OPEN request per provider per bench. The previous test left one
    // pending; answering it first is also the real sequence.
    await db.query(
      `UPDATE shortlist_requests SET status = 'withdrawn', resolved_at = now()
        WHERE shortlist_id = $1 AND provider_id = $2 AND status = 'pending'`,
      [shortlistId, providerId],
    );
    const before = await db.query<{ n: string }>(`SELECT count(*) AS n FROM referrals`);
    await db.query(
      `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by)
       VALUES ($1, $2, $3)`,
      [shortlistId, providerId, userId],
    );
    const after = await db.query<{ n: string }>(`SELECT count(*) AS n FROM referrals`);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('carries no trigger at all, because a trigger is the mechanism the rule forbids', async () => {
    const rows = await db.query<{ trigger_name: string }>(
      `SELECT trigger_name FROM information_schema.triggers
        WHERE event_object_table = 'shortlist_requests'`,
    );
    expect(rows).toEqual([]);
  });

  it('cannot claim to be referred without naming the referral', async () => {
    await expectRejection(
      () => db.query(
        `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by, status)
         VALUES ($1, $2, $3, 'referred')`,
        [shortlistId, providerId, userId],
      ),
      /shortlist_request_referred_has_referral|check constraint/i,
    );
  });

  it('cannot name a referral while still pending', async () => {
    const [ref] = await db.query<{ id: string }>(`SELECT id FROM referrals LIMIT 1`);
    await expectRejection(
      () => db.query(
        `INSERT INTO shortlist_requests (shortlist_id, provider_id, requested_by, referral_id)
         VALUES ($1, $2, $3, $4)`,
        [shortlistId, providerId, userId, ref!.id],
      ),
      /shortlist_request_referred_has_referral|check constraint/i,
    );
  });

  it('accepts the resolution the console writes: referred, with its referral', async () => {
    const [ref] = await db.query<{ id: string }>(`SELECT id FROM referrals LIMIT 1`);
    const [row] = await db.query<{ status: string }>(
      `INSERT INTO shortlist_requests
         (shortlist_id, provider_id, requested_by, status, referral_id, resolved_at)
       VALUES ($1, $2, $3, 'referred', $4, now())
       RETURNING status`,
      [shortlistId, providerId, userId, ref!.id],
    );
    expect(row!.status).toBe('referred');
  });
});

describe('§ 3.2 the staleness view', () => {
  it('runs as the caller, so row level security is not bypassed by querying through it', async () => {
    const [row] = await db.query<{ opts: string | null }>(
      `SELECT array_to_string(reloptions, ',') AS opts
         FROM pg_class WHERE relname = 'v_shortlist_items_client'`,
    );
    expect(row!.opts).toContain('security_invoker=true');
  });

  it('marks an eligible provider available', async () => {
    const rows = await db.query<{ appears_available: boolean }>(
      `SELECT appears_available FROM v_shortlist_items_client WHERE provider_id = $1`,
      [providerId],
    );
    expect(rows[0]!.appears_available).toBe(true);
  });

  it('marks a provider whose credential lapsed after publication unavailable', async () => {
    /*
     * The fixture now does what the view is FOR, which it did not before.
     *
     * It used to publish Grace Okonkwo — already expired — straight onto the bench, and
     * since 0030 the database refuses that outright: I12 says an ineligible provider
     * cannot reach a bench, and before 0030 nothing enforced it, so the fixture could
     * build a state the registry is not allowed to be in.
     *
     * The view exists for the other case, which is real and cannot be prevented: a
     * bench published on Monday holding somebody whose clearance lapses on Tuesday.
     * So: publish while eligible, then expire the credential, then read the view.
     */
    /*
     * Built here, not taken from the seed. The credential has to be expired partway
     * through this test, and every test file in this package shares one database — so
     * expiring a seeded provider's TB clearance would leave them ineligible for every
     * later fixture that picks them, in a different file, for an unrelated reason.
     */
    const [prov] = await db.query<{ id: string }>(
      `INSERT INTO providers (full_name, type, status, transports, areas, availability,
                              specialties, languages)
       VALUES ('Lapses Mid-Test, CNA', 'CNA', 'active', false,
               ARRAY['Brentwood'], ARRAY['AM'], ARRAY[]::text[], ARRAY['English'])
       RETURNING id`);
    const lapsed = prov!.id;
    for (const type of ['cna_cert', 'tb_clearance', 'cpr_bls', 'live_scan']) {
      await db.query(
        `INSERT INTO credentials
           (provider_id, type, expires_on, verified_on, verified_by, verification_source)
         VALUES ($1, $2::credential_type,
                 (now() AT TIME ZONE 'America/Los_Angeles')::date + 180,
                 (now() AT TIME ZONE 'America/Los_Angeles')::date, 'test',
                 'test fixture')`,
        [lapsed, type],
      );
    }
    expect(
      await db.query(`SELECT 1 FROM unnest(lapsed_required_credentials($1)) LIMIT 1`, [lapsed]),
      'the fixture must start from an eligible provider',
    ).toEqual([]);

    await db.query(
      `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
       VALUES ($1, $2, 2)`,
      [shortlistId, lapsed],
    );

    const before = await db.query<{ appears_available: boolean }>(
      `SELECT appears_available FROM v_shortlist_items_client WHERE provider_id = $1`,
      [lapsed],
    );
    expect(before[0]!.appears_available).toBe(true);

    await db.query(
      `UPDATE credentials
          SET expires_on = (now() AT TIME ZONE 'America/Los_Angeles')::date - 1
        WHERE provider_id = $1 AND type = 'tb_clearance' AND deleted_at IS NULL`,
      [lapsed],
    );

    const after = await db.query<{ appears_available: boolean }>(
      `SELECT appears_available FROM v_shortlist_items_client WHERE provider_id = $1`,
      [lapsed],
    );
    expect(after[0]!.appears_available).toBe(false);
  });

  it('refuses to publish somebody who is already ineligible', async () => {
    // What the view could never do, and 0030 does. Grace Okonkwo's TB clearance
    // expired, so she may not reach a bench at all — the household never sees a greyed
    // row, because the row is never written.
    const already = await providerIdByName(db, 'Grace Okonkwo');
    await expectRejection(
      () => db.query(
        `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
         VALUES ($1, $2, 3)`,
        [shortlistId, already],
      ),
      /I12: .* missing or expired/,
    );
  });

  it('exposes no credential detail — a household has no business seeing the reason', async () => {
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'v_shortlist_items_client'`,
    );
    const names = cols.map((c) => c.column_name);
    for (const leak of ['expires_on', 'verified_on', 'verification_source', 'document_url']) {
      expect(names).not.toContain(leak);
    }
  });
});

describe('§ 3.3 public intake creates no live record', () => {
  it('accepts an inquiry that is attached to no household', async () => {
    const [row] = await db.query<{ household_id: string | null; handled_at: string | null }>(
      `INSERT INTO inquiries (name, phone, care_type, area, urgency, message)
       VALUES ('Dov Rosenthal', '(626) 555-0000', 'companion', 'La Cañada', 'discharge',
               'Mum is discharged tomorrow and nobody is local.')
       RETURNING household_id, handled_at`,
    );
    expect(row!.household_id).toBeNull();
    expect(row!.handled_at).toBeNull();
  });

  it('accepts a provider application that is attached to no provider', async () => {
    const [row] = await db.query<{ provider_id: string | null }>(
      `INSERT INTO provider_applications (full_name, type, areas)
       VALUES ('A Applicant', 'CNA', ARRAY['Pasadena'])
       RETURNING provider_id`,
    );
    expect(row!.provider_id).toBeNull();
  });

  it('leaves the live record counts untouched', async () => {
    /*
     * A delta around the insert, not the seed's absolute counts.
     *
     * This asserted households=12, providers=18, cases=12 — the whole database, from
     * one test in one file, while every file in this package shares one PGlite. Any
     * fixture anywhere that inserted a provider broke it, and rls.test.ts already
     * inserts one; it passed only because that file happened to run afterwards. The
     * claim being made is that a public enquiry creates no live record, and that is a
     * statement about this insert, so it is measured around this insert.
     */
    const counts = async () => {
      const [row] = await db.query<{ households: string; providers: string; cases: string }>(
        `SELECT (SELECT count(*) FROM households)::text AS households,
                (SELECT count(*) FROM providers)::text  AS providers,
                (SELECT count(*) FROM cases)::text      AS cases`,
      );
      return row!;
    };

    const before = await counts();
    await db.query(
      `INSERT INTO inquiries (name, phone, care_type, area, urgency, message)
       VALUES ('Counts Fixture', '(310) 555-0000', 'companion', 'Brentwood', 'routine',
               'Does an enquiry make a household?')`,
    );
    expect(await counts()).toEqual(before);
  });
});

describe('§ 3.4 invite-only portal access', () => {
  it('keeps the four roles and rejects anything else', async () => {
    const rows = await db.query<{ label: string }>(
      `SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'user_role' ORDER BY e.enumsortorder`,
    );
    expect(rows.map((r) => r.label)).toEqual(['operator', 'household', 'provider', 'partner']);
  });

  it('migrated the existing operator without losing them', async () => {
    const rows = await db.query(`SELECT 1 FROM users WHERE role = 'operator'`);
    expect(rows.length).toBeGreaterThan(0);
  });

  it('lets one household have several users, which is the common case', async () => {
    const householdId = await db.query<{ household_id: string }>(
      `SELECT household_id FROM cases WHERE id = $1`, [caseId],
    ).then((r) => r[0]!.household_id);

    const [second] = await db.query<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('sibling@example.com', 'Sibling', 'household') RETURNING id`,
    );
    await db.query(
      `INSERT INTO household_users (user_id, household_id, relationship)
       VALUES ($1, $3, 'Son'), ($2, $3, 'Daughter')`,
      [userId, second!.id, householdId],
    );
    const rows = await db.query(
      `SELECT 1 FROM household_users WHERE household_id = $1`, [householdId],
    );
    expect(rows).toHaveLength(2);
  });

  it('refuses a household invite with no household on it', async () => {
    await expectRejection(
      () => db.query(
        `INSERT INTO portal_invites (email, role, token_hash, issued_by, expires_at)
         VALUES ('x@example.com', 'household', 'hash-a', 'operator', now() + interval '7 days')`,
      ),
      /check constraint|portal_invites/i,
    );
  });

  it('refuses a provider invite that names a household instead', async () => {
    const householdId = await db.query<{ id: string }>(
      `SELECT id FROM households LIMIT 1`,
    ).then((r) => r[0]!.id);
    await expectRejection(
      () => db.query(
        `INSERT INTO portal_invites (email, role, household_id, token_hash, issued_by, expires_at)
         VALUES ('y@example.com', 'provider', $1, 'hash-b', 'operator', now() + interval '7 days')`,
        [householdId],
      ),
      /check constraint|portal_invites/i,
    );
  });
});

describe('§ 3.5 a testimonial cannot outlive its consent', () => {
  it('publishes on a live consent', async () => {
    const householdId = await db.query<{ id: string }>(
      `SELECT id FROM households LIMIT 1`,
    ).then((r) => r[0]!.id);
    const [consent] = await db.query<{ id: string }>(
      `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
       VALUES ('household', $1, 'testimonial', now(), 'operator') RETURNING id`,
      [householdId],
    );
    const [t] = await db.query<{ published: boolean }>(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution, published)
       VALUES ($1, $2, 'They found someone my father actually likes.', 'James T., Brentwood', true)
       RETURNING published`,
      [householdId, consent!.id],
    );
    expect(t!.published).toBe(true);
  });

  it('refuses to publish on a revoked consent', async () => {
    const householdId = await db.query<{ id: string }>(
      `SELECT id FROM households LIMIT 1`,
    ).then((r) => r[0]!.id);
    const [consent] = await db.query<{ id: string }>(
      `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by, revoked_at)
       VALUES ('household', $1, 'testimonial', now() - interval '1 year', 'operator', now())
       RETURNING id`,
      [householdId],
    );
    await expectRejection(
      () => db.query(
        `INSERT INTO testimonials (household_id, consent_id, body, attribution, published)
         VALUES ($1, $2, 'Should never appear.', 'Anon', true)`,
        [householdId, consent!.id],
      ),
      /consent was revoked/i,
    );
  });

  it('still allows the unpublished record to exist, so revocation is not deletion', async () => {
    const householdId = await db.query<{ id: string }>(
      `SELECT id FROM households LIMIT 1`,
    ).then((r) => r[0]!.id);
    const [consent] = await db.query<{ id: string }>(
      `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by, revoked_at)
       VALUES ('household', $1, 'testimonial', now() - interval '1 year', 'operator', now())
       RETURNING id`,
      [householdId],
    );
    const [t] = await db.query<{ published: boolean }>(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution)
       VALUES ($1, $2, 'Kept, not shown.', 'Anon') RETURNING published`,
      [householdId, consent!.id],
    );
    expect(t!.published).toBe(false);
  });
});

describe('row level security covers the new tables too', () => {
  it('enables RLS on every table added by 0002', async () => {
    const rows = await db.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind = 'r' AND NOT c.relrowsecurity`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});

/**
 * I12 at the database, which it has never been before.
 *
 * `published_shortlist_items` carried no trigger. `providers.status = 'do_not_refer'`
 * was read by no SQL in the schema, `households.blocked_provider_ids` only in
 * TypeScript, and the one backstop — `appears_available` on the client view — is
 * expired-only and advisory, so `SELECT *` carries it past any query that does not test
 * it. The invariant whose wording is "no override exists, for any role" was two call
 * sites agreeing to call the same function, and T06 found them disagreeing.
 *
 * Each of these inserts straight into the table. That is the point: the refusal has to
 * hold where the application is not.
 */
describe('I12.ineligible-cannot-reach-a-bench — an ineligible provider cannot reach a bench', () => {
  let listId: string;
  let position = 10;

  async function bench(providerId: string): Promise<unknown> {
    position += 1;
    return db.query(
      `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
       VALUES ($1, $2, $3)`,
      [listId, providerId, position],
    );
  }

  /** A provider with every required credential on file and none of them lapsed. */
  async function eligibleProvider(
    name: string,
    opts: { type?: string; transports?: boolean; status?: string } = {},
  ): Promise<string> {
    const [prov] = await db.query<{ id: string }>(
      `INSERT INTO providers (full_name, type, status, transports, areas, availability,
                              specialties, languages)
       VALUES ($1, $2::provider_type, $3::provider_status, $4,
               ARRAY['Brentwood'], ARRAY['AM'], ARRAY[]::text[], ARRAY['English'])
       RETURNING id`,
      [name, opts.type ?? 'CNA', opts.status ?? 'active', opts.transports ?? false],
    );
    const needed = await db.query<{ t: string }>(
      // The matrix from the database, so the fixture cannot disagree with the gate
      // about what "every required credential" means.
      `SELECT unnest(required_credentials($1::provider_type, $2))::text AS t`,
      [opts.type ?? 'CNA', opts.transports ?? false],
    );
    for (const { t } of needed) {
      await db.query(
        `INSERT INTO credentials
           (provider_id, type, expires_on, verified_on, verified_by, verification_source)
         VALUES ($1, $2::credential_type,
                 (now() AT TIME ZONE 'America/Los_Angeles')::date + 365,
                 (now() AT TIME ZONE 'America/Los_Angeles')::date, 'test',
                 'test fixture')`,
        [prov!.id, t],
      );
    }
    return prov!.id;
  }

  let fixtureCaseId: string;

  beforeAll(async () => {
    // Its own case. 0019 allows one live bench per case, and the seeded case this file
    // uses already has one.
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, dm_relationship, cr_area)
       VALUES ('I12 fixture household', 'Fixture DM', 'Daughter', 'Brentwood')
       RETURNING id`);
    const [c] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, care, urgency, status)
       VALUES ($1, 'companion', 'routine', 'matching') RETURNING id`, [h!.id]);
    fixtureCaseId = c!.id;

    const [list] = await db.query<{ id: string }>(
      `INSERT INTO published_shortlists (case_id, published_by, note)
       VALUES ($1, 'operator', 'I12 fixture bench') RETURNING id`,
      [fixtureCaseId],
    );
    listId = list!.id;
  });

  it('publishes somebody who is eligible', async () => {
    const id = await eligibleProvider('I12 — eligible');
    await bench(id);
    const rows = await db.query(
      `SELECT 1 FROM published_shortlist_items WHERE provider_id = $1`, [id]);
    expect(rows).toHaveLength(1);
  });

  it('refuses a provider marked inactive', async () => {
    const id = await eligibleProvider('I12 — inactive', { status: 'inactive' });
    await expectRejection(() => bench(id), /is marked inactive/);
  });

  it('refuses a provider marked do not refer', async () => {
    // The status no SQL in this schema had ever read.
    const id = await eligibleProvider('I12 — do not refer', { status: 'do_not_refer' });
    await expectRejection(() => bench(id), /is marked do_not_refer/);
  });

  it('refuses a provider the household has asked not to see', async () => {
    const id = await eligibleProvider('I12 — blocked by household');
    const [row] = await db.query<{ household_id: string }>(
      `SELECT household_id FROM cases WHERE id = $1`, [fixtureCaseId]);
    await db.query(
      `UPDATE households SET blocked_provider_ids = blocked_provider_ids || $2::uuid
        WHERE id = $1`, [row!.household_id, id]);
    try {
      await expectRejection(() => bench(id), /asked not to be referred/);
    } finally {
      await db.query(
        `UPDATE households
            SET blocked_provider_ids = array_remove(blocked_provider_ids, $2::uuid)
          WHERE id = $1`, [row!.household_id, id]);
    }
  });

  it('refuses a provider with a required credential missing', async () => {
    const id = await eligibleProvider('I12 — missing credential');
    await db.query(
      `UPDATE credentials SET deleted_at = now()
        WHERE provider_id = $1 AND type = 'live_scan'`, [id]);
    await expectRejection(() => bench(id), /live_scan missing or expired/);
  });

  it('refuses a provider with a required credential expired', async () => {
    const id = await eligibleProvider('I12 — expired credential');
    await db.query(
      `UPDATE credentials
          SET expires_on = (now() AT TIME ZONE 'America/Los_Angeles')::date - 1
        WHERE provider_id = $1 AND type = 'tb_clearance'`, [id]);
    await expectRejection(() => bench(id), /tb_clearance missing or expired/);
  });

  it('refuses a transporting provider with no auto insurance', async () => {
    /*
     * The conditional half of the matrix, and the one T06 is about: `lib/portal.ts`
     * passed `transports: false` as a literal, so a provider who drives a household's
     * parent with neither auto insurance nor a licence on file passed the client
     * portal's check. Every provider in the seed is transports=false, so the invented
     * value and the real one agreed on all of them.
     */
    const id = await eligibleProvider('I12 — drives, uninsured', { transports: true });
    await db.query(
      `UPDATE credentials SET deleted_at = now()
        WHERE provider_id = $1 AND type = 'auto_insurance'`, [id]);
    await expectRejection(() => bench(id), /auto_insurance missing or expired/);
  });

  it('refuses a provider who has been removed from the registry', async () => {
    const id = await eligibleProvider('I12 — deleted');
    await db.query(`UPDATE providers SET deleted_at = now() WHERE id = $1`, [id]);
    await expectRejection(() => bench(id), /removed from the registry/);
  });

  it('refuses on UPDATE as well as INSERT', async () => {
    // Otherwise a bench row could be moved onto an ineligible provider afterwards,
    // which is the same outcome by a different statement.
    const good = await eligibleProvider('I12 — update, before');
    const bad = await eligibleProvider('I12 — update, after', { status: 'do_not_refer' });
    await bench(good);
    await expectRejection(
      () => db.query(
        `UPDATE published_shortlist_items SET provider_id = $2 WHERE provider_id = $1`,
        [good, bad]),
      /is marked do_not_refer/);
  });
});
