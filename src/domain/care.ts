/**
 * Care-type vocabulary, shared by every surface.
 *
 * These live in the library rather than in a component because the marketing site, the
 * client portal and the console must describe the same thing with the same words. A
 * second copy of CARE_LABEL is how "Post-surgical" becomes "Post surgical" on one page.
 */
import type {
  CareType, CaseStatusValue, ProviderType, UrgencyValue, EndReasonValue,
} from '../schema';

export const CARE_LABEL: Record<CareType, string> = {
  companion: 'Companion',
  personal_care: 'Personal care',
  skilled_nursing: 'Skilled nursing',
  post_surgical: 'Post-surgical',
  overnight_newborn: 'Overnight newborn',
  respite: 'Respite',
  hospice_support: 'Hospice support',
};

/**
 * Care types that are private duty nursing under Civil Code § 1812.524, and so cannot be
 * referred without an ordering physician on the household record (I11).
 */
export const SKILLED: readonly CareType[] =
  ['skilled_nursing', 'post_surgical', 'hospice_support'] as const;

export function isSkilled(care: string): boolean {
  return (SKILLED as readonly string[]).includes(care);
}

/**
 * The provider types Chapter 7 attaches to regardless of what the case is called.
 *
 * §§ 1812.524–1812.533 govern a nurses' registry. The obligations are about referring a
 * nurse: the physician's order (§ 1812.524), the assignment log (§ 1812.529), the
 * residence disclosure (§ 1812.533(b)(4)). None of them says "unless the case was filed
 * as companionship".
 */
export const CHAPTER_7_TYPES: readonly ProviderType[] = ['RN', 'LVN'] as const;

/**
 * Whether Chapter 7 applies — by who was referred, not by what the case is called.
 *
 * `PERMITTED` in domain/match.ts allows an RN or LVN for companionship, personal care,
 * respite and overnight newborn care, and correctly: a registered nurse may sit with
 * somebody. But every Chapter 7 gate in the system keyed on the care type instead, and
 * none of those four is in `SKILLED`. So an RN referred for overnight newborn care got
 * no § 1812.529 log sheet, no § 1812.524 physician check and no residence disclosure —
 * three statutory obligations switched off by the word on the case file.
 *
 * `providerType` is null where no provider has been chosen yet. Then the care type is
 * all there is to go on, which is why the gate on `cases` can only ever be the first of
 * two: the second is on the referral, where the person is known. `chapter_7_applies()`
 * in SQL (migration 0029) is this same predicate, and tests/assignment.test.ts fails if
 * they part company.
 */
export function chapter7Applies(
  providerType: ProviderType | null | undefined,
  care: string,
): boolean {
  if (providerType && (CHAPTER_7_TYPES as readonly string[]).includes(providerType)) {
    return true;
  }
  return isSkilled(care);
}

export const URGENCY_LABEL: Record<UrgencyValue, string> = {
  discharge: 'Discharge',
  same_day: 'Same day',
  next_day: 'Next day',
  routine: 'Routine',
};

/** Queue order. Discharge first; it is the one with a hospital bed waiting on it. */
export const URGENCY_ORDER: Record<UrgencyValue, number> = {
  discharge: 0, same_day: 1, next_day: 2, routine: 3,
};

export const STATUS_LABEL: Record<CaseStatusValue, string> = {
  inquiry: 'Enquiry',
  matching: 'Matching',
  referred: 'Referred',
  active: 'Active',
  paused: 'Paused',
  ended: 'Ended',
};

/**
 * § 8: a fixed list, one option of which is the direct-arrangement case. As free text it
 * would be left blank, and the number that matters most would not exist.
 */
export const END_REASON_LABEL: Record<EndReasonValue, string> = {
  moved_to_direct_arrangement: 'Moved to a direct arrangement with the referred provider',
  care_no_longer_needed: 'Care no longer needed',
  hospitalized: 'Hospitalised',
  moved_to_facility: 'Moved to a facility',
  deceased: 'Care recipient died',
  cost: 'Cost',
  household_dissatisfied: 'Household dissatisfied',
  provider_unavailable: 'Referred provider no longer available',
  moved_to_another_agency: 'Moved to another agency',
  other: 'Other',
};
