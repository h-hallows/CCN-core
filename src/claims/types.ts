/**
 * A public claim, and what makes it true.
 *
 * THE PRINCIPLE, which is the whole of work order 04 § 0: every public claim is bound to
 * a queryable fact, and a claim whose binding returns nothing does not ship.
 *
 * WHY THIS AND NOT MORE LINT. `src/lint/forbidden.mjs` already refuses a list of
 * sentences — "total safety", "fully insured", "best rates" — and that is necessary and
 * insufficient, because the four worst claims on the live WordPress site are not all
 * forbidden vocabulary. Three are false and the fourth, *"we verify active California
 * state licenses"*, is TRUE and is the best thing the business does. A word list cannot
 * tell them apart, and neither can a reader, because they sit in one paragraph. What
 * separates them is that one is bound to a record somebody keeps and three are bound to
 * nothing — and that `we verify licences with the board` becomes false in the month the
 * verification stops happening, with no edit to the page.
 *
 * So the lint stays as the second line. The first line is that a claim cannot be written
 * into the codebase without declaring what makes it true, and the build refuses a claim
 * whose declaration does not resolve.
 *
 * ONE CLAIM, ONE SENTENCE, ONE PLACE. A claim's `text` is the only occurrence of that
 * sentence in the repository; components render `<Claim id="…" />` and never a literal.
 * That is what makes the register load-bearing rather than a second copy of the
 * marketing drifting beside the first.
 */

export type ClaimKind =
  /** Bound to a live query. The number renders from the binding. */
  | 'measured'
  /** Bound to the existence of records. Renders as a statement of practice. */
  | 'recorded'
  /** True by construction of the system. Bound to a test, not to data. */
  | 'structural'
  /** A quotation or restatement of law. Bound to a citation. */
  | 'statutory';

export type ClaimBinding =
  /**
   * A named function in the measurement registry. `fn` is a STRING on purpose — the
   * register is data, and data that imports functions is no longer inspectable by a
   * script, a test or a reviewer. The cost is that a typo is a runtime failure rather
   * than a type error, which is why an unknown name fails the build loudly.
   *
   * `mustSatisfy` is this codebase's addition to the work order's shape, and it closes
   * the gap the work order itself names: "if p50 comes back at 38 hours, the claim text
   * changes to match the measurement". Without a predicate on the VALUE, a claim that
   * promises 24 hours keeps rendering while the measurement drifts to 38, and the
   * register would be enforcing only that somebody is still measuring. The comparison is
   * written beside the sentence it supports, so the two cannot disagree silently.
   */
  | {
    via: 'query';
    fn: string;
    nullable: false;
    staleAfterDays: number;
    /** A comparison the measured value must satisfy, e.g. `'<= 24'`. */
    mustSatisfy?: `${'<=' | '>=' | '<' | '>'} ${number}`;
  }
  /**
   * A count of records against a bound, which is two different claims depending on which
   * bound is set.
   *
   * `minRows` — THE PRACTICE IS HAPPENING. "We publish rate ranges" needs ranges to
   * exist, and the predicate carries its own recency, so the claim goes dark when the
   * practice lapses rather than when somebody notices.
   *
   * `maxRows: 0` — THERE IS NO COUNTEREXAMPLE, which is the shape a UNIVERSAL needs and
   * the one this register first got wrong. "Before we refer anyone, we inspect their
   * licence" was bound to `minRows: 1` over inspected credentials, and the first run of
   * the build gate against the live database failed it: a pre-launch roster has no
   * inspections, because it has nobody on it. That is not a lapsed practice — the
   * sentence is vacuously true, and "we have never referred anybody without inspecting"
   * is exactly what an empty roster means.
   *
   * So a universal is bound to the absence of a counterexample: the predicate selects
   * the rows that would make the sentence FALSE, and the bound is zero. An empty table
   * satisfies it, and the first licence recorded without an inspection breaks it.
   *
   * Both may be set, which is how "we do this, and we have never failed to" is said.
   */
  | {
    via: 'records';
    table: string;
    predicate: string;
    minRows?: number;
    maxRows?: number;
  }
  /**
   * An invariant test that must exist and pass.
   *
   * WHAT THE BUILD CAN AND CANNOT CHECK, said plainly rather than implied: the build
   * checks that a test with this id EXISTS in the suite, by reading the test files. It
   * does not run the suite — a production build that ran every invariant test against
   * the deployment's own database would be a different and much worse idea. Passing is
   * enforced by CI, which runs the suite on every push and is red when one fails.
   *
   * The id is the string in the test's own name, so `it('I5.rates-provider-set: …')`
   * binds. `tests/claims.test.ts` in each repository asserts every id resolves.
   */
  | { via: 'test'; testId: string }
  /**
   * A statutory text. The file must exist, be non-empty, and quote the provision — a
   * citation that names § 1812.5095(h) and a file that does not mention it is the
   * commonest way a quotation drifts from what it claims to quote.
   */
  | { via: 'citation'; statute: string; textPath: string };

export interface Claim {
  /** Stable, dotted, and the only handle anything uses. e.g. `response.first-referral-24h`. */
  id: string;
  /** The exact public sentence. One claim, one sentence. */
  text: string;
  kind: ClaimKind;
  /** The provisions this claim is exposed under, cited. Printed in a build failure. */
  exposure: string[];
  binding: ClaimBinding;
  /** Route paths where this claim may render. `'*'` for every page. */
  surfaces: string[];
  review: 'monthly' | 'quarterly' | 'on-change';
  owner: 'operator' | 'counsel' | 'engineering';
  /**
   * Set while a claim is registered but must not render yet — the work order's
   * response-time claim is the case: it exists so the measurement obligation is
   * recorded, and it does not ship until the measured p50 supports it.
   *
   * A withheld claim is still asserted against its binding when the binding can be
   * resolved; what changes is that an unresolvable one is a WARNING rather than a build
   * failure, and `<Claim>` renders nothing.
   */
  withheldUntil?: string;
}

/** What a binding resolved to, per claim. */
export interface ClaimResult {
  id: string;
  ok: boolean;
  withheld: boolean;
  /** The resolved value, where the binding produces one. */
  value?: number | null;
  /** Why it failed, in a sentence a build log can print. */
  why?: string;
}

export interface ClaimReport {
  results: ClaimResult[];
  /** Claims that failed and are not withheld. A non-empty list fails a build. */
  failures: ClaimResult[];
  /** Claims that failed while withheld, or that are withheld and resolvable. */
  warnings: ClaimResult[];
}
