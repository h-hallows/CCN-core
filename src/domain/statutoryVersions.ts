/**
 * Which version each statutory text is at, as one fact both applications can read.
 *
 * THE PROBLEM THIS SOLVES, AND WHY IT IS HERE RATHER THAN BESIDE THE TEXTS.
 *
 * `disclosures.statutory_versions` (migration 0038) records the version of every
 * statutory text in force at the moment a disclosure was given — because one
 * `statutory_version` column answered for four documents and three of four labels on the
 * household's own compliance screen were wrong whenever the texts diverged, which they
 * do today.
 *
 * The texts themselves live in `CCN-external/content/statutory/`, which is correct: they
 * are content, and the public platform is what renders them. But the row is written by
 * the CONSOLE, inside the referral transaction, and the console has no copy of them. So
 * the version numbers — not the wording — live here, where both applications already
 * read the shape of the compliance record from.
 *
 * `CCN-external: tests/statutory.test.ts` asserts that each text's own `VERSION` matches
 * its entry here, so the two cannot drift. Bumping a text means bumping both, and the
 * test says so by name.
 *
 * The keys are the document keys the portal uses, not the citations: § 1812.5095(f)
 * covers both the oral disclosure and the written statement, so a citation cannot
 * identify a document.
 */
export const STATUTORY_VERSIONS = {
  /** The spoken disclosure. § 1812.5095(f), reproduced verbatim. */
  oral: '1',
  /** The written statement that follows it within three business days. § 1812.5095(f). */
  written: '1',
  /**
   * The residence disclosure. § 1812.533(b)(4), counsel draft — questions 8 and 19.
   *
   * At '1' from 2 December 2026: the first sentence now uses § 1812.533(b)(4)'s own
   * phrase, "the services of a home health agency". Bumped although nothing was ever
   * delivered at '0' — the status has been `draft` since the file was written and
   * `isDeliverable` refuses it — because the rule is that wording changes bump the
   * version, and a rule with an exception for "it did not matter this time" is how the
   * one that did matter gets missed.
   */
  nurses_registry: '1',
  /** Where to complain about licensed nursing care. § 1812.533(b)(4), unfilled. */
  complaints: '0',
  /** The notice given to a provider. § 1812.5095(d), counsel draft — question 8. */
  provider_notice: '0',
  /** The referral-agency line in the site footer. § 1812.5095(h). */
  referral_agency_line: '1',
} as const;

export type StatutoryDocumentKey = keyof typeof STATUTORY_VERSIONS;

/**
 * Whether each statutory text is one anybody could have delivered yet.
 *
 * WHY THIS IS HERE, which is the same reason the versions are and a sharper one.
 *
 * The texts live in `CCN-external/content/statutory/`, each carrying its own `status` —
 * `statute`, `approved`, `draft` or `unfilled` — and `isDeliverable` there decides what
 * the household's portal will render. The DELIVERY RECORD is written by the console, in
 * `CCN-Registry/lib/domain/referral.ts`, and the console has no copy of the texts. So
 * until this map existed the console could not ask the one question that makes a
 * delivery record true: is there a document to deliver at all?
 *
 * THE DISTINCTION THAT MATTERS, and the only one this map is used to enforce:
 *
 *  - `unfilled` means the content is a business fact nobody has supplied. The text is an
 *    empty string. NOBODY can have delivered it — not by portal, not by post, not by
 *    hand — so a record saying somebody did is false on its face, and the console
 *    refuses to write one.
 *  - `draft` means the text exists and counsel has not signed it off. The portal will
 *    not serve it, and whether to hand it to a household anyway is a judgment for the
 *    operator with their lawyer, not an arithmetic the software can do. So a draft does
 *    NOT block recording a delivery. Software that refused would be inventing a
 *    prohibition the statute does not contain, and § 1812.5095(f) requires no particular
 *    channel.
 *
 * `CCN-external: tests/statutory.test.ts` asserts that each text's own `status` matches
 * its entry here, exactly as it does for the version numbers, so the two cannot drift.
 * Changing a status means changing both, and that test says so by name.
 */
export const STATUTORY_STATUS = {
  /** § 1812.5095(f), reproduced verbatim. */
  oral: 'statute',
  /** § 1812.5095(f), reproduced verbatim. */
  written: 'statute',
  /** § 1812.533(b)(4), counsel draft — questions 8 and 19. */
  nurses_registry: 'draft',
  /**
   * § 1812.533(b)(4). The District Attorney's and the Department of Consumer Affairs'
   * addresses and telephone numbers, which nobody has supplied, so the document's text
   * is empty. This is the entry that stops a delivery being recorded.
   */
  complaints: 'unfilled',
  /** § 1812.5095(d), counsel draft — question 8. */
  provider_notice: 'draft',
  /** § 1812.5095(h), the footer line. Verbatim. */
  referral_agency_line: 'statute',
} as const satisfies Record<StatutoryDocumentKey, 'statute' | 'approved' | 'draft' | 'unfilled'>;

/**
 * Is there a text at all?
 *
 * Deliberately NOT named `isDeliverable`, because CCN-external has a function of that
 * name meaning something stricter — that the portal will serve it, which a draft fails.
 * Two functions with one name and two meanings across a repository boundary is how the
 * stricter one ends up enforced where the looser one was meant, or the reverse. This one
 * answers only "could a human being have handed this over", and that is the question a
 * delivery record turns on.
 */
export function hasTextToDeliver(key: StatutoryDocumentKey): boolean {
  return STATUTORY_STATUS[key] !== 'unfilled';
}
