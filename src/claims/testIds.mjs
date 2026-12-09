/**
 * The invariant-test ids a structural claim may be bound to, as DATA.
 *
 * WHY THIS FILE EXISTS, and it is the kind of thing only running the gate finds. A
 * structural claim names a test — "this sentence is true by construction, and here is
 * the construction" — and the build resolves that name by looking for the test. The
 * public platform's build looked in its own `tests/` and in
 * `node_modules/@h-hallows/core/tests`, and the second does not exist: this package's
 * `files` field ships `src`, `migrations` and `INVARIANTS.md`, and nothing else. So two
 * claims failed the gate for a reason that was entirely about packaging.
 *
 * Shipping `tests/` would have fixed it and is the wrong fix: an application would then
 * carry this package's whole suite to answer one question, and the question is "does a
 * test with this id exist", which is a fact that fits in a list.
 *
 * WHAT KEEPS THE LIST HONEST. `tests/claims.test.ts` scans this package's own suite and
 * asserts that every id here is in it and that every id in it that looks like an
 * invariant binding is here. So the list cannot drift from the tests in either
 * direction, and a test renamed without updating this file fails in core rather than
 * silently un-binding a sentence on a website.
 *
 * Plain JavaScript for the same reason `registry.mjs` is: a plain node process has to be
 * able to read it.
 */
export const INVARIANT_TEST_IDS = [
  /** I5 — nothing defaults, computes, suggests or caps a provider's rate. */
  'I5.rates-provider-set',
  /** I2 — no table implies training, work direction, correction or issued equipment. */
  'I2.no-work-direction',
  /** I6 / § 1812.530 — no column anywhere deducts from what a provider earns. */
  'I6.no-provider-charge',
  /** § 1812.5095(b) — the matcher's role cannot read marketing consent. */
  'T55.matcher-cannot-read-consent',
  /** 0053 — a re-referral inside the window cannot carry a fee. */
  'T61.no-fee-in-window',
  /** I13 / 0051 — no published review may name or near-name a referred provider. */
  'I13.reviews-name-no-provider',
  /*
   * § 1812.531 — no column anywhere could hold a payment for a referral, in either
   * direction. The test behind this is the strongest construction in the schema and was
   * bound to nothing: a two-list sweep of 22 money words against 6 parties in 11 shapes,
   * with four planted columns proving it catches them and two lawful ones proving it
   * does not over-reach. Three pages said "there is nowhere in our records to put one"
   * and none of them was registered.
   */
  'I6.no-referral-payment',
  /*
   * I12 / 0030 — a BEFORE INSERT OR UPDATE trigger on `published_shortlist_items` that
   * refuses a deleted, inactive, blocked or lapsed provider. `/vetting` says "there is
   * no override for that — not for a favourite, not for an urgent discharge", which is
   * the sentence on that page a reader would most want held to a mechanism.
   */
  'I12.ineligible-cannot-reach-a-bench',
];

/** True when this id names a test that ships with this package's suite. */
export function isInvariantTestId(testId) {
  return INVARIANT_TEST_IDS.includes(testId);
}
