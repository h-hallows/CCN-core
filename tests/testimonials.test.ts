/**
 * R23 — a published testimonial may not show the registry working.
 *
 * THE FOUR SENTENCES, all live on the WordPress property, all in a client's voice:
 *
 *   "securing the best rates"
 *   "you can negotiate the rates"
 *   "any number of hours and any day"
 *   "receiving care from Century City Concierge Nursing"
 *
 * Each shows the registry setting price, controlling a schedule, or rendering care. In a
 * client's voice they are harder to walk back than a marketing claim, because the
 * business published them as a true account of what happened.
 *
 * THE POINT OF THIS FILE IS THE LAST DESCRIBE. The judgement exists twice — TypeScript
 * for the console's screen, SQL for the trigger — and two implementations of one
 * judgement are a defect in this codebase unless something asks both. So the corpus runs
 * through both, and a disagreement fails here rather than in production, which is the
 * same arrangement `chapter_7_applies` and `required_credentials` have.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client';
import { seededDb } from '../src/testing/db';
import {
  TESTIMONIAL_RULES, testimonialProblems, testimonialRefusal,
} from '../src/domain/testimonials';

let db: DbHandle;
let householdId: string;
let consentId: string;

beforeAll(async () => {
  db = await seededDb();
  const [h] = await db.query<{ id: string }>(
    `SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
  householdId = h!.id;
  const [c] = await db.query<{ id: string }>(
    `INSERT INTO consents (subject_type, subject_id, kind, granted_at, granted_by)
     VALUES ('household', $1, 'testimonial_subject', now(), 'operator') RETURNING id`,
    [householdId]);
  consentId = c!.id;
});

/** Attempt to publish. Resolves on success, rejects with the rule's own message. */
async function publish(body: string): Promise<void> {
  await db.query(
    `INSERT INTO testimonials (household_id, consent_id, body, attribution)
     VALUES ($1, $2, $3, 'A daughter, Century City')`,
    [householdId, consentId, body],
  );
}

/** The live site's own sentences, as a corpus. */
const LIVE_SITE = [
  { quote: 'They were wonderful at securing the best rates for us.', rule: 'R23a' },
  { quote: 'The nice thing is you can negotiate the rates directly.', rule: 'R23a' },
  { quote: 'We have been receiving care from Century City for eight months.', rule: 'R23b' },
  { quote: 'They sent a lovely girl who comes on Tuesdays.', rule: 'R23d' },
  { quote: 'We could have any number of hours and any day we liked.', rule: 'R23c' },
] as const;

describe('the judgement, in TypeScript', () => {
  it('names the rule for each of the live site\'s own sentences', () => {
    for (const { quote, rule } of LIVE_SITE) {
      const problems = testimonialProblems(quote);
      expect(problems.map((p) => p.rule), quote).toContain(rule);
    }
  });

  it('cites a provision for every rule, because a refusal has to be arguable', () => {
    for (const rule of TESTIMONIAL_RULES) {
      expect(rule.provisions.length, rule.id).toBeGreaterThan(0);
      expect(rule.why.length, rule.id).toBeGreaterThan(40);
    }
  });

  it('reports every problem rather than the first', () => {
    /*
     * A testimonial is edited once, with a person on the telephone. A refusal that
     * reveals one problem at a time wastes that call.
     */
    const two = 'They sent somebody lovely and secured the best rates for us.';
    const rules = testimonialProblems(two).map((p) => p.rule);
    expect(rules).toContain('R23a');
    expect(rules).toContain('R23d');
  });

  it('refuses on an error and not on a warning', () => {
    expect(testimonialRefusal('We could have any number of hours.')).toBeNull();
    expect(testimonialRefusal('They secured the best rates.')?.rule).toBe('R23a');
  });

  it('leaves a lawful testimonial alone', () => {
    /*
     * The shape a publishable one takes, and it is not a lesser review: it praises the
     * introduction, which is the thing the business actually did.
     */
    const good = 'They understood the situation in one call and introduced two people '
      + 'the next day. We agreed the rate with her directly and it has worked since.';
    expect(testimonialProblems(good)).toEqual([]);
  });
});

describe('the same judgement, at the database', () => {
  it('refuses each error-severity sentence, naming the rule', async () => {
    for (const { quote, rule } of LIVE_SITE) {
      const expected = TESTIMONIAL_RULES.find((r) => r.id === rule)!;
      if (expected.severity !== 'error') continue;
      await expect(publish(quote), quote).rejects.toThrow(new RegExp(rule));
    }
  });

  it('accepts the warning-severity one, because tone is not the database\'s job', async () => {
    /*
     * R23c is probably a household describing the flexibility their provider offered,
     * which is true and is the provider's flexibility rather than the registry's. A
     * database refusing it would be deciding a question of tone; the console shows it to
     * the operator instead.
     */
    await publish('We could have any number of hours and any day we liked, which helped.');
  });

  it('refuses on an update as well as an insert', async () => {
    const [t] = await db.query<{ id: string }>(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution)
       VALUES ($1, $2, 'A careful introduction, handled well.', 'A son, Westwood')
       RETURNING id`, [householdId, consentId]);
    await expect(db.query(
      `UPDATE testimonials SET body = $2 WHERE id = $1`,
      [t!.id, 'They secured the best rates for us.'],
    )).rejects.toThrow(/R23a/);
  });

  it('reads the attribution as well as the body', async () => {
    await expect(db.query(
      `INSERT INTO testimonials (household_id, consent_id, body, attribution)
       VALUES ($1, $2, 'Grateful for the help.', 'A family who they sent somebody to')`,
      [householdId, consentId],
    )).rejects.toThrow(/R23d/);
  });
});

describe('the two implementations agree', () => {
  /**
   * THE ASSERTION THIS FILE EXISTS FOR. The patterns are written twice — JavaScript
   * regex for the console's screen, POSIX regex for the trigger — and nothing but this
   * stops them drifting. A sentence the screen accepts and the database refuses is an
   * operator told their work is fine and then losing it; the reverse is a published
   * sentence nobody checked.
   */
  const CORPUS = [
    ...LIVE_SITE.map((l) => l.quote),
    'They understood the situation in one call and introduced two people the next day.',
    'We agreed her rate directly and she has been with us since March.',
    'The written statement arrived two days later, as they said it would.',
    'Nobody was negotiating rates on our behalf, which we liked.',
    'She scheduled her own hours with us and it worked out.',
    'Receiving care from the nurse we chose has been a relief.',
    'Best decision we made all year.',
    'Any day of the week suited them.',
  ];

  it('matches the same sentences, rule by rule', async () => {
    for (const rule of TESTIMONIAL_RULES) {
      for (const sentence of CORPUS) {
        const inTs = rule.pattern.test(sentence);
        const [row] = await db.query<{ hit: boolean }>(
          `SELECT lower($1) ~ $2 AS hit`, [sentence, rule.sql]);
        expect(
          row!.hit,
          `${rule.id} disagrees on "${sentence}": TypeScript ${inTs}, SQL ${row!.hit}`,
        ).toBe(inTs);
      }
    }
  });

  it('has a SQL form for every rule, so none is enforced in one place only', () => {
    for (const rule of TESTIMONIAL_RULES) {
      expect(rule.sql.length, `${rule.id} has no SQL form`).toBeGreaterThan(5);
      // A JavaScript-only construct in a POSIX pattern is the drift this catches early.
      expect(rule.sql, `${rule.id}'s SQL form uses \\s, which POSIX does not know`)
        .not.toMatch(/\\[sdwb]/);
    }
  });
});
