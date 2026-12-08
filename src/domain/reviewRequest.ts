/**
 * Who may be asked for a review, when, and in whose words — work order 04 T58.
 *
 * EVERY RULE HERE IS ALSO IN THE DATABASE, and this module exists so the console can
 * say WHY before an operator presses something rather than catching an exception
 * afterwards. Migration 0058 is the authority; `tests/reviewRequest.test.ts` asserts
 * the two agree on each boundary, because a pre-check that is more permissive than the
 * trigger is a confusing error message and one that is stricter is a rule nobody can
 * find.
 */

/** The gate the work order names. */
export const REVIEW_GATE_DAYS = 14;

/** The re-ask floor, which the work order does not name. See the migration for why. */
export const REVIEW_REASK_DAYS = 180;

/** An override needs a reason somebody wrote, not a keystroke. */
export const MIN_OVERRIDE_REASON = 12;

export type ReviewRequestRefusal =
  | { ok: false; reason: 'no_referral'; message: string }
  | { ok: false; reason: 'too_soon'; message: string; readyOn: Date }
  | { ok: false; reason: 'asked_recently'; message: string; askedOn: Date }
  | { ok: false; reason: 'override_needs_a_reason'; message: string };

export type ReviewRequestVerdict = { ok: true } | ReviewRequestRefusal;

export interface ReviewRequestFacts {
  firstReferralAt: Date | null;
  caseStatus: string;
  lastRequestedAt: Date | null;
  recipientKind: 'household_contact' | 'other';
  overrideReason?: string | null;
  now?: Date;
}

const day = 86_400_000;

export function reviewRequestVerdict(facts: ReviewRequestFacts): ReviewRequestVerdict {
  const now = facts.now ?? new Date();

  if (facts.recipientKind === 'other') {
    const reason = facts.overrideReason?.trim() ?? '';
    if (reason.length < MIN_OVERRIDE_REASON) {
      return {
        ok: false,
        reason: 'override_needs_a_reason',
        /*
         * The message names the person it is protecting. "Override reason required" is
         * a form error; this is the argument, and it is the argument an operator needs
         * at the moment they are about to type "n/a".
         */
        message: 'Say why this is not going to the household contact. The default is the '
          + 'person who arranged the care; the care recipient may be recovering from '
          + 'surgery, in a hospice, or living with dementia, and a request for a public '
          + 'review is not a thing to send them without a reason on the record.',
      };
    }
  }

  if (!facts.firstReferralAt) {
    return {
      ok: false,
      reason: 'no_referral',
      message: 'Nobody has been referred on this case, so there is no service to review.',
    };
  }

  if (facts.lastRequestedAt) {
    const floor = new Date(facts.lastRequestedAt.getTime() + REVIEW_REASK_DAYS * day);
    if (floor > now) {
      return {
        ok: false,
        reason: 'asked_recently',
        askedOn: facts.lastRequestedAt,
        message: 'This household has already been asked, and silence is an answer. They '
          + 'are looking after a parent.',
      };
    }
  }

  /*
   * A CASE THAT HAS ENDED MAY BE ASKED AT ANY TIME, which is the clause worth defending.
   * The obvious reading is that an arrangement which fell apart inside a fortnight is
   * the last household to ask — and that is exactly backwards. Refusing to ask the
   * households whose arrangements did not work out is how a review page comes to
   * describe a service nobody received.
   */
  if (facts.caseStatus === 'ended') return { ok: true };

  const ready = new Date(facts.firstReferralAt.getTime() + REVIEW_GATE_DAYS * day);
  if (ready > now) {
    return {
      ok: false,
      reason: 'too_soon',
      readyOn: ready,
      message: `The first referral was ${facts.firstReferralAt.toISOString().slice(0, 10)}`
        + ` and the gate is ${REVIEW_GATE_DAYS} days. A review asked for in the first `
        + 'week measures relief that somebody turned up, not whether the arrangement '
        + 'works.',
    };
  }

  return { ok: true };
}

/**
 * The claim the request text comes from.
 *
 * Exported as an id rather than as a string so the console stores the id and renders
 * the register's text — one place the public wording lives, which is the whole argument
 * of the register.
 */
export const REVIEW_REQUEST_CLAIM_ID = 'review.request-asks-about-the-registry';
