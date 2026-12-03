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
