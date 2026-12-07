/**
 * § 1812.533(c) — the evidence behind the register, and the floor nothing deletes past.
 *
 * `advertising_log` answers "were you advertising on 14 March". This table answers "what
 * did it SAY on 14 March", which is the question a dispute actually turns on — and it
 * carries the registered claims the page rendered, so the answer includes what the
 * business held to make those sentences true at the time.
 *
 * THE RETENTION FLOOR IS A TRIGGER AND NOT A CONVENTION, which is the part worth
 * testing. § 1812.533(c) requires a year; this keeps thirteen months so a January query
 * can answer for the previous January. A pruning script is the thing most likely to be
 * rewritten by somebody who has not read the statute, so the database refuses rather than
 * trusting it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function capture(opts: {
  source?: string; url?: string; text?: string; capturedAt?: string; claims?: string[];
} = {}): Promise<string> {
  const text = opts.text ?? 'Care at home, arranged by someone who answers the phone.';
  const [row] = await db.query<{ id: string }>(
    `INSERT INTO advertising_snapshots
       (source, url, content_sha, text, claim_ids, captured_at, release_sha)
     VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()), $7)
     RETURNING id`,
    [
      opts.source ?? 'platform',
      opts.url ?? 'https://example.test/',
      sha(text),
      text,
      opts.claims ?? ['model.no-direction'],
      opts.capturedAt ?? null,
      'abc1234',
    ],
  );
  return row!.id;
}

describe('a capture', () => {
  it('records what the page said, with a hash of the markup', async () => {
    const id = await capture({ text: 'We refer; you engage directly.' });
    const [row] = await db.query<{ content_sha: string; text: string }>(
      `SELECT content_sha, text FROM advertising_snapshots WHERE id = $1`, [id]);
    expect(row!.text).toBe('We refer; you engage directly.');
    expect(row!.content_sha).toBe(sha('We refer; you engage directly.'));
  });

  it('refuses a hash that is not one', async () => {
    // A `content_sha` of "unknown" or an empty string is worse than no column: it reads
    // as evidence and proves nothing.
    await expect(db.query(
      `INSERT INTO advertising_snapshots (source, url, content_sha, text)
       VALUES ('platform', 'https://example.test/x', 'not-a-hash', 'copy')`,
    )).rejects.toThrow(/advertising_snapshots_sha|check constraint/i);
  });

  it('carries the registered claims the page rendered', async () => {
    /*
     * THE COLUMN WORTH INSISTING ON. In a dispute the question is not only what the page
     * said but what the business believed made it true on that date, and the claims
     * register answers it. A snapshot without this is a photograph; with it, it is a
     * record of a position.
     */
    const id = await capture({ claims: ['screening.board-verified', 'model.no-direction'] });
    const [row] = await db.query<{ claim_ids: string[] }>(
      `SELECT claim_ids FROM advertising_snapshots WHERE id = $1`, [id]);
    expect(row!.claim_ids).toContain('screening.board-verified');
  });

  it('distinguishes the platform from the live WordPress property', async () => {
    /*
     * T54. The obligation attaches to the LIVE advertising, which today is the WordPress
     * site rather than this platform — so both are captured until migration completes,
     * and the first WordPress capture is expected to record copy that violates the
     * statute. That is the correct outcome: a record that begins before remediation is
     * more credible than one that begins after.
     */
    await capture({ source: 'wordpress', url: 'https://centurycityconcierge.com/', claims: [] });
    const [row] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM advertising_snapshots WHERE source = 'wordpress'`);
    expect(row!.n).toBeGreaterThan(0);
  });

  it('refuses a source nobody decided on', async () => {
    await expect(db.query(
      `INSERT INTO advertising_snapshots (source, url, content_sha, text)
       VALUES ('facebook', 'https://x.test/', $1, 'copy')`, [sha('copy')],
    )).rejects.toThrow(/advertising_snapshots_source|check constraint/i);
  });
});

describe('it is evidence', () => {
  it('cannot be edited', async () => {
    const id = await capture();
    await expect(db.query(
      `UPDATE advertising_snapshots SET text = 'something else' WHERE id = $1`, [id],
    )).rejects.toThrow(/is not\s*edited|not edited/i);
  });

  it('cannot be deleted inside thirteen months', async () => {
    const id = await capture();
    await expect(db.query(
      `DELETE FROM advertising_snapshots WHERE id = $1`, [id],
    )).rejects.toThrow(/1812\.533\(c\)/);
  });

  it('refuses a deletion at twelve months, which is inside the statute', async () => {
    /*
     * The edge the floor exists for: § 1812.533(c) requires a year, and a row at twelve
     * months and a day is still the record that answers for last year. Thirteen months
     * is one past the floor so a January query can answer for the previous January.
     */
    const id = await capture({
      capturedAt: new Date(Date.now() - 370 * 86_400_000).toISOString(),
    });
    await expect(db.query(
      `DELETE FROM advertising_snapshots WHERE id = $1`, [id],
    )).rejects.toThrow(/1812\.533\(c\)/);
  });

  it('allows a prune past thirteen months', async () => {
    const id = await capture({
      capturedAt: new Date(Date.now() - 420 * 86_400_000).toISOString(),
    });
    await db.query(`DELETE FROM advertising_snapshots WHERE id = $1`, [id]);
    const [row] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM advertising_snapshots WHERE id = $1`, [id]);
    expect(row!.n).toBe(0);
  });
});

describe('who may touch it', () => {
  it('is out of the matcher\'s reach', async () => {
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      const [row] = await db.query<{ ok: boolean }>(
        `SELECT has_table_privilege('ccn_match', 'advertising_snapshots', $1) AS ok`,
        [privilege]);
      expect(row!.ok, `ccn_match has ${privilege}`).toBe(false);
    }
  });

  it('cannot be written by the public role', async () => {
    /*
     * `ccn_app` reads and does not write. The snapshot job runs in CI with its own
     * connection string, so the application needs no INSERT — and a public role that
     * could write the advertising record would be the § 1812.529 false-entry problem one
     * table over.
     */
    const [write] = await db.query<{ ok: boolean }>(
      `SELECT has_table_privilege('ccn_app', 'advertising_snapshots', 'INSERT') AS ok`);
    expect(write!.ok).toBe(false);
    const [read] = await db.query<{ ok: boolean }>(
      `SELECT has_table_privilege('ccn_app', 'advertising_snapshots', 'SELECT') AS ok`);
    expect(read!.ok).toBe(true);
  });
});
