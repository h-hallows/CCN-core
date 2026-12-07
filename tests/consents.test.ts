/**
 * Marketing consent, and the role that cannot read it.
 *
 * THE TRAP THIS IS ABOUT. Conditioning referrals on marketing consent is a control
 * indicium under § 1812.5095(b): a registry that sends more work to providers who agree
 * to appear in its advertising is paying for publicity in the one currency a referred
 * provider's income depends on. The policy answer — "we promise marketing consent does
 * not affect matching" — is unprovable, which means it is worth whatever a plaintiff's
 * analysis says it is worth.
 *
 * The schema answer is checkable: the code that chooses providers runs as a role with no
 * SELECT on `consents`. These tests are that check, and the claim
 * `consent.marketing-is-free` in the register is bound to them.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import { operatorClaims, withRole } from '../src/db/withRole';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

describe('the purposes a consent can carry', () => {
  it('accepts the five work order 04 purposes and keeps the original three', async () => {
    const [h] = await db.query<{ id: string }>(
      `SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
    const [p] = await db.query<{ id: string }>(
      `SELECT id FROM providers WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
    const kinds = [
      ['household', h!.id, 'photo'], ['household', h!.id, 'testimonial'],
      ['household', h!.id, 'case_study'], ['household', h!.id, 'testimonial_subject'],
      ['household', h!.id, 'testimonial_author'], ['household', h!.id, 'third_party_mention'],
      ['provider', p!.id, 'provider_marketing'], ['provider', p!.id, 'provider_photo'],
    ] as const;
    for (const [type, id, kind] of kinds) {
      await db.query(
        `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
         VALUES ($1, $2, $3, now(), 'operator')`, [type, id, kind]);
    }
    const [row] = await db.query<{ n: number }>(
      `SELECT count(DISTINCT kind)::int AS n FROM consents`);
    expect(row!.n).toBeGreaterThanOrEqual(8);
  });

  it('refuses a purpose nobody agreed to a vocabulary for', async () => {
    const [p] = await db.query<{ id: string }>(
      `SELECT id FROM providers WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
    await expect(db.query(
      `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
       VALUES ('provider', $1, 'anything_at_all', now(), 'operator')`, [p!.id],
    )).rejects.toThrow(/consents_kind_check|check constraint/i);
  });

  it('has no column that could delay a revocation', async () => {
    /*
     * Revocable at any time with NO notice period, enforced by absence. The natural
     * "improvement" here is a thirty-day notice field, and it would turn a withdrawal
     * into a month of continued advertising somebody has said no to.
     */
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'consents'`);
    const names = cols.map((c) => c.column_name);
    for (const shaped of ['notice_period', 'notice_days', 'revocable_from', 'effective_from']) {
      expect(names, `consents.${shaped} would delay a withdrawal`).not.toContain(shaped);
    }
    expect(names, 'nothing records the withdrawal at all').toContain('revoked_at');
  });
});

describe('T55.matcher-cannot-read-consent', () => {
  it('T55.matcher-cannot-read-consent: the match role has no access to consents', async () => {
    /*
     * The assertion the public claim is bound to. Asked of the catalogue rather than by
     * attempting a read, so it covers every privilege rather than the one SELECT a test
     * happened to try.
     */
    for (const table of ['consents', 'testimonials', 'referral_feedback']) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const [row] = await db.query<{ ok: boolean }>(
          `SELECT has_table_privilege('ccn_match', $1, $2) AS ok`, [table, privilege]);
        expect(row!.ok, `ccn_match has ${privilege} on ${table}`).toBe(false);
      }
    }
  });

  it('is refused in practice, not only in the catalogue', async () => {
    await expect(withRole(db, 'ccn_match', operatorClaims(), (tx) =>
      tx.query(`SELECT count(*) FROM consents`)))
      .rejects.toThrow(/permission denied/i);
  });

  it('can still read everything a shortlist is computed from', async () => {
    /*
     * The other half, and the half that would break the console if it were wrong: a
     * boundary that also stops the matcher working is a boundary somebody removes on the
     * day a screen goes blank.
     */
    const counts = await withRole(db, 'ccn_match', operatorClaims(), async (tx) => {
      const out: Record<string, number> = {};
      for (const table of ['providers', 'credentials', 'cases', 'households', 'referrals']) {
        const [row] = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
        out[table] = Number(row!.n);
      }
      return out;
    });
    expect(counts.providers, 'the matcher cannot see the roster').toBeGreaterThan(0);
    expect(counts.cases).toBeGreaterThan(0);
  });

  it('cannot write anything at all', async () => {
    // Choosing who is on a bench is a read. Publishing it is a write the console makes
    // as itself, and this role has no INSERT, UPDATE or DELETE anywhere.
    const writable = await db.query<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'ccn_match' AND privilege_type <> 'SELECT'
        ORDER BY table_name, privilege_type`);
    expect(writable, 'ccn_match holds a write privilege').toEqual([]);
  });

  it('is not a login role', async () => {
    // It is a posture the console drops into, never a connection of its own: a password
    // for it would be a fourth credential to mint, rotate and lose.
    const [row] = await db.query<{ canlogin: boolean }>(
      `SELECT rolcanlogin AS canlogin FROM pg_roles WHERE rolname = 'ccn_match'`);
    expect(row!.canlogin).toBe(false);
  });
});
