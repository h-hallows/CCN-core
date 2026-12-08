/**
 * I13 — a public review attaches to the registry, never to a nurse.
 *
 * WHY THIS IS AN INVARIANT. A public review naming a provider is the registry publishing
 * an account of her work as its own service quality, which reads as employment and
 * supervision — § 1812.5095(b)(1) and (b)(6). It also defeats I7 through a side door: I7
 * keeps feedback out of provider discipline on the INTERNAL path, and a five-star page
 * saying "Anthony was wonderful" is the same information on the public one, where it
 * becomes a rating whether or not anybody built one.
 *
 * The live WordPress property publishes "Caregiver Anthony" by name. That is the case
 * this file is written from, and the trigger below refuses exactly it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';

let db: DbHandle;
let householdId: string;
let consentId: string;
let provider: { id: string; fullName: string; firstName: string };

beforeAll(async () => {
  db = await seededDb();
  const [h] = await db.query<{ id: string }>(
    `SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
  householdId = h!.id;
  const [c] = await db.query<{ id: string }>(
    `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
     VALUES ('household', $1, 'testimonial', now(), 'operator') RETURNING id`,
    [householdId]);
  consentId = c!.id;
  const [p] = await db.query<{ id: string; full_name: string }>(
    `SELECT id, full_name FROM providers
      WHERE deleted_at IS NULL AND length(split_part(full_name, ' ', 1)) >= 4
      ORDER BY created_at, id LIMIT 1`);
  provider = {
    id: p!.id, fullName: p!.full_name, firstName: p!.full_name.split(' ')[0]!,
  };
});

async function publish(body: string, attribution = 'A daughter, Beverly Hills'): Promise<void> {
  await db.query(
    `INSERT INTO testimonials (household_id, consent_id, body, attribution)
     VALUES ($1, $2, $3, $4)`,
    [householdId, consentId, body, attribution],
  );
}

describe('the structural half', () => {
  it('has no column that could point at a provider', async () => {
    /*
     * The half that cannot be worked around. T57 asks for `provider_id` to be ABSENT
     * rather than nullable, and the difference matters: a nullable column is a column
     * somebody fills in, and an aggregate over it is one `GROUP BY` away.
     */
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'testimonials'
        ORDER BY column_name`);
    const names = cols.map((c) => c.column_name);
    expect(names.length, 'the testimonials table is missing').toBeGreaterThan(3);
    for (const forbidden of ['provider_id', 'referral_id', 'rating', 'stars', 'score']) {
      expect(names, `testimonials.${forbidden} would attach praise to a person`)
        .not.toContain(forbidden);
    }
  });

  it('shares no join path with the internal feedback table', async () => {
    /*
     * I7 and I13 are the same rule on two paths, and the way they would be defeated
     * together is a foreign key between the two tables — at which point a provider's
     * record can aggregate public praise and the internal immutable feedback becomes a
     * rating. Asserted against the catalogue: neither table references the other.
     */
    const links = await db.query<{ src: string; dst: string }>(
      `SELECT c.conrelid::regclass::text AS src, c.confrelid::regclass::text AS dst
         FROM pg_constraint c
        WHERE c.contype = 'f'
          AND ((c.conrelid::regclass::text = 'testimonials'
                AND c.confrelid::regclass::text = 'referral_feedback')
            OR (c.conrelid::regclass::text = 'referral_feedback'
                AND c.confrelid::regclass::text = 'testimonials'))`);
    expect(links, 'a join between public reviews and internal feedback').toEqual([]);
  });
});

/*
 * THE ID IS IN THE TITLE BECAUSE A SENTENCE RESTS ON IT. The review request template
 * (T58, `review.request-asks-about-the-registry`) is registered against this block: the
 * request tells a household "we do not publish anything that identifies them", and this
 * is what makes that true whatever the household writes back.
 */
describe('I13.reviews-name-no-provider — the trigger', () => {
  it('refuses a review that names a referred provider', async () => {
    await expect(publish(`${provider.firstName} was wonderful with my mother.`))
      .rejects.toThrow(/I13/);
    await expect(publish(`${provider.firstName} was wonderful with my mother.`))
      .rejects.toThrow(new RegExp(provider.fullName.split(' ')[0]!));
  });

  it('refuses a near miss, which is how a name survives a careless edit', async () => {
    /*
     * One insertion rather than one deletion, and the reason is the rule's own floor.
     * The first version of this test truncated the name — and a four-letter name
     * truncated is a three-letter word, which the trigger deliberately ignores, because
     * short words collide with ordinary English within one edit. So the near miss is
     * tested in the direction that stays above the floor, and the floor's own behaviour
     * is tested below.
     */
    const typo = `${provider.firstName}a came every Tuesday and was kind.`;
    await expect(publish(typo)).rejects.toThrow(/I13/);
  });

  it('ignores a word too short to be anything but a coincidence', async () => {
    /*
     * The floor, stated as behaviour. Three letters of a name is not a name; it is
     * "and", "was", "ida". The cost is a review that says "Ann was lovely" getting
     * through, and that cost is the reason I13 also tells a human what to look for.
     */
    const shortened = provider.firstName.slice(0, 3);
    await publish(`${shortened} xxx: the introduction itself was handled well.`,
      'A cousin, Bel Air');
  });

  it('refuses a name in the attribution as well as in the body', async () => {
    await expect(publish(
      'The whole arrangement worked, and we are grateful.',
      `${provider.firstName}'s family`,
    )).rejects.toThrow(/I13/);
  });

  it('accepts a review about the registry', async () => {
    /*
     * The shape a lawful review takes, and it is not a lesser review: this is the one
     * that praises what the business actually does, which is the introduction.
     */
    await publish(
      'They understood the situation in one call and introduced someone the next day. '
      + 'We agreed the rate directly and it has worked since.',
      'A daughter, Century City',
    );
    const [row] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM testimonials WHERE household_id = $1`, [householdId]);
    expect(row!.n).toBeGreaterThan(0);
  });

  it('does not refuse an ordinary word that happens to be close to a short name', async () => {
    /*
     * The conservative half, asserted so it stays conservative. A gate that refuses a
     * review for containing "and" or "idea" is a gate somebody disables, and then I13 is
     * enforced by nothing.
     */
    await publish(
      'The idea of hiring someone directly was daunting and they made it simple. '
      + 'Every question got an answer the same day.',
      'A son, Westwood',
    );
  });

  it('refuses the name on an update, not only on the insert', async () => {
    const [t] = await db.query<{ id: string }>(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution)
       VALUES ($1, $2, 'A careful, professional introduction.', 'A niece, Brentwood')
       RETURNING id`, [householdId, consentId]);
    await expect(db.query(
      `UPDATE testimonials SET body = $2 WHERE id = $1`,
      [t!.id, `${provider.firstName} was the one who came.`],
    )).rejects.toThrow(/I13/);
  });
});

describe('within_one_edit', () => {
  /*
   * Hand-rolled because `fuzzystrmatch` is absent on the embedded engine this suite
   * runs against, and an invariant that behaves differently in test and in production is
   * not an invariant. So the function gets its own tests rather than being trusted.
   */
  const edit = async (a: string, b: string): Promise<boolean> => {
    const [row] = await db.query<{ ok: boolean }>(
      `SELECT within_one_edit($1, $2) AS ok`, [a, b]);
    return row!.ok;
  };

  it('knows equal strings', async () => {
    expect(await edit('rosalind', 'rosalind')).toBe(true);
  });

  it('knows one substitution, insertion and deletion', async () => {
    expect(await edit('rosalind', 'rosalend')).toBe(true);
    expect(await edit('rosalind', 'rosalinds')).toBe(true);
    expect(await edit('rosalind', 'rosalin')).toBe(true);
  });

  it('refuses two edits', async () => {
    expect(await edit('rosalind', 'rosaland')).toBe(true);
    expect(await edit('rosalind', 'rosulund')).toBe(false);
    expect(await edit('rosalind', 'anthony')).toBe(false);
  });

  it('short-circuits on length rather than comparing', async () => {
    expect(await edit('anthony', 'anthonyxx')).toBe(false);
  });
});
