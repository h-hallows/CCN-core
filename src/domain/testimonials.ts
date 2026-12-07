/**
 * What a published testimonial may not say, and why each rule is one.
 *
 * THE FOUR SENTENCES THIS IS WRITTEN FROM, all of them live on the WordPress property,
 * all of them in a client's own voice:
 *
 *   "securing the best rates"
 *   "you can negotiate the rates"
 *   "any number of hours and any day"
 *   "receiving care from Century City Concierge Nursing"
 *
 * Each one shows the registry setting price, controlling schedule, or rendering care —
 * and in a client's voice it is HARDER to walk back than a marketing claim, because the
 * business published it as a true account of what happened. A nine-factor analysis does
 * not care whose sentence it was; it cares that the registry published it.
 *
 * WHY THIS IS A DOMAIN MODULE AND NOT ONLY A LINT RULE. Testimonials are rows, not
 * files: they arrive through the console from a household that consented, and the
 * patterns have to meet them there. So the rules live here once, in TypeScript for the
 * console's own screen and in SQL for the trigger in migration 0055, and
 * `tests/testimonials.test.ts` runs both over the same corpus — which is the only thing
 * that keeps two implementations of one judgement from drifting.
 *
 * ERROR VERSUS WARNING, and the line is about who is described. A sentence that says the
 * registry set a price, sent a person, or gave care is an error: it describes the
 * registry doing something it must not do, and no amount of context makes it publishable.
 * "Any number of hours" is a warning: it is a household describing flexibility they
 * experienced, which is true and is the provider's flexibility rather than the
 * registry's — worth a human looking, not worth a refusal.
 */

export interface TestimonialRule {
  /** `R23a`…, so a refusal can name the rule a reader can look up. */
  id: string;
  /** The judgement, in TypeScript. */
  pattern: RegExp;
  /** The same judgement, as a POSIX regex for the database trigger. */
  sql: string;
  severity: 'error' | 'warn';
  /** What it shows, said as the refusal says it. */
  why: string;
  provisions: string[];
}

export const TESTIMONIAL_RULES: readonly TestimonialRule[] = [
  {
    id: 'R23a',
    /*
     * A DETERMINER IS ALLOWED BETWEEN THE TWO WORDS, and that is a deliberate widening
     * of the rule as the work order wrote it. Its own regex was `(best|better|lowest|
     * negotiate|negotiated|negotiable)\s+rates?` — and one of the four sentences it
     * lists is "you can negotiate the rates", which that pattern does not match. The
     * list is the authority on what must be caught; the regex beside it was a sketch.
     *
     * "You can negotiate the rates" is also the one of the four that is TRUE: rates are
     * provider-set and negotiable, and this registry says so itself on its pricing page.
     * It is refused HERE because a household's published account of negotiating is the
     * registry brokering a price in the voice that is hardest to walk back — and because,
     * commercially, telling a buyer at a hundred and ten dollars an hour that the price
     * is negotiable reads as underemployed rather than generous.
     */
    pattern: /\b(best|better|lowest|cheapest|negotiate|negotiated|negotiable)\s+(the\s+|your\s+|our\s+|their\s+|his\s+|her\s+)?rates?\b/i,
    sql: '(best|better|lowest|cheapest|negotiate|negotiated|negotiable)[[:space:]]+((the|your|our|their|his|her)[[:space:]]+)?rates?',
    severity: 'error',
    why: 'this says the registry got the household a price. The provider sets their own '
      + 'rate and it stays negotiable between the household and them — a testimonial '
      + 'crediting the registry with the number is the registry setting the price, in '
      + 'the one voice that is hardest to walk back.',
    provisions: ['Civ. Code § 1812.5095(b)(3)', 'Unemp. Ins. Code § 687.2(c)'],
  },
  {
    id: 'R23b',
    pattern: /\breceiv\w*\s+care\s+from\s+(century|ccn|the\s+registry|them)\b/i,
    sql: 'receiv[[:alpha:]]*[[:space:]]+care[[:space:]]+from[[:space:]]+(century|ccn|the[[:space:]]+registry|them)',
    severity: 'error',
    why: 'this says the registry gave the care. A referral registry introduces people; '
      + 'the care is given by the person the household engaged, and a published account '
      + 'saying otherwise is the entity describing itself as a provider of care.',
    provisions: ['Civ. Code § 1812.5095(h)', 'Health & Saf. Code § 1726'],
  },
  {
    id: 'R23d',
    pattern: /\b(they|she|he|the\s+registry|ccn)\s+(sent|assigned|scheduled|placed|rostered)\b/i,
    sql: '(they|she|he|the[[:space:]]+registry|ccn)[[:space:]]+(sent|assigned|scheduled|placed|rostered)',
    severity: 'error',
    why: 'this says somebody was sent, assigned or scheduled. The registry refers and '
      + 'the household engages; "they sent a lovely girl on Tuesday" is work direction '
      + 'described in a client’s own words.',
    provisions: ['Civ. Code § 1812.5095(b)(5)', 'Unemp. Ins. Code § 687.2(e)'],
  },
  {
    id: 'R23c',
    pattern: /\bany\s+(number\s+of\s+hours|day|time|hours)\b/i,
    sql: 'any[[:space:]]+(number[[:space:]]+of[[:space:]]+hours|day|time|hours)',
    severity: 'warn',
    why: 'this reads as the registry offering unlimited availability. It is probably a '
      + 'household describing the flexibility their provider offered, which is true and '
      + 'is the provider’s flexibility rather than the registry’s — worth a '
      + 'second look before it is published, not a refusal.',
    provisions: ['Civ. Code § 1812.5095(b)(5)'],
  },
];

export interface TestimonialProblem {
  rule: string;
  severity: 'error' | 'warn';
  matched: string;
  why: string;
  provisions: string[];
}

/**
 * Every rule a testimonial breaks, in order.
 *
 * All of them rather than the first, because a testimonial is edited once with a person
 * on the telephone and a refusal that reveals one problem at a time wastes that call.
 */
export function testimonialProblems(text: string): TestimonialProblem[] {
  const out: TestimonialProblem[] = [];
  for (const rule of TESTIMONIAL_RULES) {
    const found = rule.pattern.exec(text);
    if (!found) continue;
    out.push({
      rule: rule.id,
      severity: rule.severity,
      matched: found[0],
      why: rule.why,
      provisions: rule.provisions,
    });
  }
  return out;
}

/** The first error, or null. What a publish path refuses on. */
export function testimonialRefusal(text: string): TestimonialProblem | null {
  return testimonialProblems(text).find((p) => p.severity === 'error') ?? null;
}
