import type { StatutoryDocumentKey } from './statutoryVersions';

/**
 * Which statutory documents one referral delivers — the superset posture, as a decision
 * with a name instead of a habit spread over two applications.
 *
 * WHY THIS IS A FUNCTION AND NOT A PARAGRAPH IN A README.
 *
 * The posture has been "give both disclosures on every referral" since the statutory
 * texts were written, and it was enacted in two unrelated places: the console records a
 * § 1812.5095(f) oral disclosure on every referral it makes, and the household's own
 * documents screen listed the oral and written statements unconditionally while gating
 * the Chapter 7 pair on a column. Nothing anywhere stated the posture, so there was
 * nowhere to change it — the question counsel is being asked would have come back to an
 * answer that had to be implemented by searching.
 *
 * THE QUESTION IT IS WAITING ON. § 1812.524(b): a nurses' registry "which makes or plans
 * to make referrals for nurses' employment other than private duty nursing shall comply
 * with Chapters 1 … and 2 … with respect to those referrals". The natural reading is
 * that Chapter 7 governs alone where the referral IS private duty nursing, and therefore
 * that § 1812.5095 — the oral disclosure, the written statement, the provider notice —
 * does not reach a private duty nursing referral at all. If that is right, the superset
 * hands a household a document telling it the nurse "may be your employee", about a
 * person § 1812.524(c) defines as self-employed.
 *
 * WHY IT IS NOT FLIPPED HERE. Withholding a disclosure that turns out to have been
 * required is the direction that cannot be undone: § 1812.5095(k) makes an intentional
 * violation unfair competition at $2,500 a violation, and the household's record would
 * be missing a document it was entitled to. Handing over one document too many is a
 * confusing letter. Counsel decides which, and the question is COUNSEL.md 20 — the two
 * candidate return values are both written below so the answer is a one-line change.
 *
 * WHAT THIS IS NOT ABOUT. § 1812.5095(g) bars specifying that a worker is self-employed
 * or an independent contractor in any notice. Reproducing the (f) written statement
 * cannot breach (g), because (f) and (g) open on the same condition — "An employment
 * agency referring a domestic worker to a job" — so either both apply or neither does.
 * `CCN-external: tests/statutory.test.ts` asserts that shared trigger against the
 * transcribed statute, because the whole argument rests on it.
 */
export type DisclosurePostureName = 'superset' | 'chapter_7_only' | 'chapter_2_only';

export interface DisclosurePosture {
  readonly posture: DisclosurePostureName;
  /** In the order a household should be shown them. */
  readonly deliver: readonly StatutoryDocumentKey[];
}

/** § 1812.5095(f). Both halves: the one spoken, and the one mailed after it. */
const CHAPTER_2_PAIR = ['oral', 'written'] as const;

/** § 1812.533(b)(4). The residence disclosure and the complaint contacts with it. */
const CHAPTER_7_PAIR = ['nurses_registry', 'complaints'] as const;

/**
 * What a Chapter 7 referral delivers if counsel answers that § 1812.524(b) means what it
 * appears to mean. Declared rather than described: flipping the posture is returning
 * this instead, and a reviewer can see exactly what would stop being delivered.
 */
export const CHAPTER_7_ONLY: DisclosurePosture = {
  posture: 'chapter_7_only',
  deliver: CHAPTER_7_PAIR,
};

export const SUPERSET: DisclosurePosture = {
  posture: 'superset',
  deliver: [...CHAPTER_2_PAIR, ...CHAPTER_7_PAIR],
};

export const CHAPTER_2_ONLY: DisclosurePosture = {
  posture: 'chapter_2_only',
  deliver: CHAPTER_2_PAIR,
};

/**
 * `chapter7` is the question `chapter_7_applies(provider_type, care_type)` answers in the
 * database, and it is passed in rather than recomputed: the disclosure row carries the
 * answer the trigger derived at the moment the referral was made, and a referral made
 * last March must be shown the documents that were due then, not the ones a provider's
 * current type would imply.
 */
export function disclosuresFor(chapter7: boolean): DisclosurePosture {
  return chapter7 ? SUPERSET : CHAPTER_2_ONLY;
}
