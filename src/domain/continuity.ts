/**
 * What a referring professional's continuing relationship with the family is — T59.
 *
 * WHY THE REGISTRY ASKS. A geriatric care manager is not a discharge planner with a
 * different job title. The planner's involvement ends when the patient leaves the
 * building; the care manager is engaged by the family and is still there in March,
 * which changes three things at once:
 *
 *   1. WHO REPORTS A BAD MATCH. The fourteen-day re-referral window
 *      (`service.rereferral-14d`) is invoked by the household, and a family with a care
 *      manager will often say it to the care manager rather than to us. Knowing in
 *      advance that somebody else is listening is the difference between hearing about
 *      it on day nine and hearing about it never.
 *   2. WHO THE DISCLOSURES GO TO. Nothing here changes that: § 1812.533(b)(4) is owed
 *      to the patient before they are under the care of nursing personnel, and
 *      § 1812.5095(f) to the person engaging the provider. A professional in the middle
 *      is not a delivery route for either, and `src/domain/disclosurePosture.ts` is
 *      where that is enforced. The field records a fact; it does not redirect a duty.
 *   3. § 1812.531. A care manager engaged by a family is plausibly the patient's AGENT,
 *      and the statute bars dividing fees with "any physician, surgeon, nurse, hospital,
 *      patient, or their agents or employees" with no materiality element. So the more
 *      continuous the relationship, the more certainly no money may ever flow — which is
 *      the reverse of how a referral channel is usually built, and the reason the only
 *      new thing this field could ever justify is a telephone call.
 *
 * WHAT IT IS NOT. Not an authority claim, and not a key. A professional who answers
 * `ongoing_engagement` is told more about nothing: what a partner may read about a
 * family is decided by `household_shares_outcome_with_partner()` and by that family,
 * and `tests/continuity.test.ts` asserts that every value of this field returns the
 * identical projection. The one way this field could become dangerous is by being read
 * as consent, so the test that says it is not comes before the feature that uses it.
 *
 * ONE AXIS, deliberately. "How long are you in this family's life" and "do you hold
 * written authority to act for them" are different questions with different answers, and
 * an enum that mixes them produces a value nobody can act on. This is the first; the
 * second is the household's to answer, not the professional's.
 */

export const CONTINUITY_ROLES = [
  /** Engaged by the family on an ongoing basis. Still their care manager afterwards. */
  'ongoing_engagement',
  /** Staying with it until the care is in place, then stepping back. */
  'through_placement',
  /** The involvement ends at the handover — the discharge planner's ordinary case. */
  'handover_at_discharge',
  /** One introduction and no continuing role. */
  'single_referral',
  /** Genuinely not settled yet, which on a Friday afternoon is most of them. */
  'not_settled',
] as const;

export type ContinuityRole = (typeof CONTINUITY_ROLES)[number];

/**
 * In the professional's own voice, because they are the one choosing it.
 *
 * Short on purpose: these are option labels rather than copy, and the sentence that
 * explains what each answer means to us belongs on the surface that renders it, where
 * the R21 claims lint can see it.
 */
export const CONTINUITY_LABEL: Record<ContinuityRole, string> = {
  ongoing_engagement: 'I am their care manager and stay involved',
  through_placement: 'I stay with it until the care is in place',
  handover_at_discharge: 'My involvement ends at the handover',
  single_referral: 'A single referral, with no continuing role',
  not_settled: 'Not settled yet',
};

export function isContinuityRole(value: unknown): value is ContinuityRole {
  return typeof value === 'string'
    && (CONTINUITY_ROLES as readonly string[]).includes(value);
}

/**
 * Whether this professional is still there after the referral is made.
 *
 * The one derived question worth asking, and it has exactly one use: deciding whether
 * the re-referral window is worth saying out loud to them. Somebody who hands over at
 * discharge cannot act on it; somebody who is still the family's care manager in March
 * is the person most likely to be told first that the match is wrong.
 *
 * `not_settled` is false, which is the conservative direction: it withholds a sentence
 * rather than addressing somebody as though they had committed to staying.
 */
export function continuesAfterPlacement(role: ContinuityRole): boolean {
  return role === 'ongoing_engagement' || role === 'through_placement';
}

/**
 * The SQL vocabulary, for the CHECK in migration 0059.
 *
 * Exported so `tests/continuity.test.ts` can assert the constraint and this list agree
 * — the same shape as `required_credentials()` mirroring `REQUIRED`. A value added here
 * and not to the migration is a form that posts something the database refuses, which
 * is a 500 on a referral at five on a Friday.
 */
export const CONTINUITY_SQL_LIST = CONTINUITY_ROLES.map((r) => `'${r}'`).join(', ');
