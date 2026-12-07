/**
 * The I9 ruleset, as data. One copy, every consumer.
 *
 * § 1812.5095(g): a nurses' registry must not hold itself out as the employer of the
 * providers it refers, and must not characterise them as its contractors either.
 * Providers are *referred providers*.
 *
 * Two of these terms are about licensure rather than employment, and matter most on the
 * public surface:
 *
 *  - "home health" implies a Home Health Agency licence. A registry is exempt from that
 *    licensure under HSC § 1726(c) precisely because it is not one, and describing
 *    itself in those words forfeits the exemption it relies on.
 *  - the bond and licence terms are forbidden by § 1812.5095(i)–(j), which bars a
 *    registry from advertising its surety bond or any licensure at all.
 */

/** Forbidden in any operator-, provider- or client-facing copy. */
export const FORBIDDEN_COPY = [
  'independent contractor',
  'self-employed',
  'self employed',
  'our nurses',
  'our caregivers',
  'our staff',
  'our employees',
  'home health',
  'surety bond',
  'bonded and insured',
  'licensed and bonded',
];

/**
 * The statutory texts are the one place these words may appear, and the exception
 * covers ALL of them rather than `employee` alone.
 *
 * § 1812.5095(f)'s written statement contains "independent contractor" verbatim, and the
 * § 1812.533(b)(4) residence disclosure contains both "self-employed" and "home health
 * agency" — the statute puts them there. Meanwhile § 1812.5095(g) bars CCN from using
 * those same labels in its own copy.
 *
 * The distinction the build has to hold: statutory text is reproduced exactly; CCN's own
 * copy never uses those labels. Scoping the exception to one directory is what keeps
 * those two facts from collapsing into each other.
 *
 * Paths are matched as substrings of the path relative to the linted root, so the
 * exception travels with the files rather than with a filename convention.
 */
export const EMPLOYEE_TERM = 'employee';

export const STATUTORY_ALLOWED_IN = [
  'content/statutory/',
  'components/content/statutory/',
];

/**
 * Forbidden everywhere, including the statutory directory. No statute contains these.
 *
 * § 1812.5095(i) bars a nurses' registry from advertising or referring to its surety
 * bond, and (j) from representing that it is licensed, approved or regulated by any
 * public body. The three phrases that were here are the compound forms — and bare
 * "bonded", bare "insured" of the registry, "fully insured", "licensed" of the registry,
 * "accredited", "certified by" and "award" all passed.
 *
 * (i) and (j) are not about compound phrases; they are about the claim. "We are bonded"
 * and "bonded and insured" say the same thing to a reader, and the statute reaches the
 * first as plainly as the second.
 *
 * WHY SOME OF THESE ARE PHRASES AND NOT WORDS. "Licensed" alone cannot be banned: the
 * registry writes about a provider's RN licence on nearly every surface, and
 * `licensed vocational nurse` is a job title. So the ban is on the forms that make the
 * REGISTRY the subject — "we are licensed", "fully licensed", "licensed registry",
 * "state licensed" — and `tests/invariants.test.ts` plants each one.
 *
 * The same reasoning for "insured": a provider's auto insurance is a credential this
 * system tracks by name.
 */
export const NEVER_ALLOWED = [
  // § 1812.5095(i) — the bond, in any form.
  'surety bond',
  'bonded and insured',
  'licensed and bonded',
  'we are bonded',
  'fully bonded',
  'bonded registry',
  'bonded agency',
  // § 1812.5095(j) — licensure, approval or regulation of the registry itself.
  'we are licensed',
  'we are insured',
  'fully licensed',
  'fully insured',
  'licensed registry',
  'licensed agency',
  'state licensed',
  'state-licensed',
  'state approved',
  'state-approved',
  'state regulated',
  'state-regulated',
  'licensed by the state',
  'approved by the state',
  'accredited',
  'accreditation',
];

/** @deprecated kept for callers that have not moved to STATUTORY_ALLOWED_IN. */
export const EMPLOYEE_ALLOWED_IN = STATUTORY_ALLOWED_IN;

export function isStatutoryPath(relativePath) {
  return STATUTORY_ALLOWED_IN.some((allowed) => relativePath.includes(allowed));
}

/**
 * The terms that actually appear in the statutory texts, and nothing else.
 *
 * The exception used to be the whole of FORBIDDEN_COPY minus NEVER_ALLOWED, which meant
 * "our nurses", "our caregivers", "our staff" and "our employees" were all permitted
 * inside `content/statutory/`. No statute contains any of them — they are possessive
 * forms about the registry's own relationship to the people it refers, which is exactly
 * what § 1812.5095(g) bars, and a statutory directory is no reason to allow them.
 *
 * FOUR terms are in the texts because the legislature put them there, and the fourth is
 * the one a list written from memory leaves out. § 1812.5095(f)'s written statement
 * contains "independent contractor"; the § 1812.533(b)(4) residence disclosure contains
 * "home health agency"; both contain "employee"; and "self-employed" is the statute's
 * own word for the subject of Chapter 7 — § 1812.524(a) defines a nursing service as the
 * assignment of a "private duty, self-employed" nurse and (c) defines a private duty
 * nurse as "a self-employed nurse", which is the definition § 1812.533(b)(4) incorporates
 * by reference. Earlier remediation notes recorded that the word was not statutory and
 * should be struck from the disclosure; `content/statutory/sources/civ-1812.524-533.txt`
 * is why that is now checkable rather than remembered.
 *
 * "home health" is the one that matters most to get right in both directions. HSC
 * § 1726(c) exempts a registry from Home Health Agency licensure precisely because it is
 * not one, so the registry describing ITSELF in those words forfeits the exemption it
 * relies on — which is why it is in FORBIDDEN_COPY. The residence disclosure uses the
 * phrase to tell the patient what the registry is not, and refusing it there would make
 * the statutory text unshippable.
 *
 * The first draft of this list had three terms and the linter rejected the residence
 * disclosure on the fourth. That is the control working, and the reason the list is
 * written out rather than derived: a derived list would have been quietly right or
 * quietly wrong, and this one was loudly wrong.
 */
export const STATUTORY_EXCEPTIONS = [
  'independent contractor',
  'self-employed',
  'self employed',
  'home health',
  EMPLOYEE_TERM,
];

/** The copy terms that apply to a given file. */
export function copyTermsFor(relativePath) {
  const all = [...FORBIDDEN_COPY, EMPLOYEE_TERM, ...NEVER_ALLOWED];
  if (isStatutoryPath(relativePath)) {
    /*
     * Reproducing the statute is the whole job of these files, and the exception is as
     * narrow as the statute makes it. Everything else stays banned, including the
     * possessive-our forms the old exception let through and the § 1812.5095(i)-(j)
     * advertising claims no statutory text contains.
     */
    return all.filter((term) => !STATUTORY_EXCEPTIONS.includes(term));
  }
  return all;
}

/**
 * Forbidden identifiers: I1 training, I2 work direction, I7 correction, I8 equipment.
 *
 * The earlier form was word-bounded and so missed camelCase entirely — `tasks` was
 * caught but `taskList` was not, which is exactly how one of these would reach the
 * codebase in practice.
 */
const IDENTIFIER_RULES = [
  { alternation: 'training|course|courses|module|modules|curriculum|competency|competencies', invariant: 'I1' },
  { alternation: 'care_?plan|task|tasks|duty|duties|checklist|checklists', invariant: 'I2' },
  { alternation: 'performance_?review|coaching|corrective_?action|discipline|write_?up', invariant: 'I7' },
  { alternation: 'uniform|uniforms|badge|badges|equipment_?assignment|device_?assignment|inventory', invariant: 'I8' },
];

/**
 * Longest alternative first. Regex alternation is ordered, so with `task|tasks` the
 * shorter one wins at the same position, the trailing `s` then reads as part of a longer
 * word, and `tasks` slips through. Sorting here rather than by hand means adding a term
 * later cannot reintroduce that.
 */
function longestFirst(alternation) {
  return alternation.split('|').sort((a, b) => b.length - a.length).join('|');
}

/**
 * Fixed phrases in which a forbidden identifier is not the thing the invariant is about.
 *
 * `private duty nursing` is Civil Code § 1812.524's own name for the service this
 * registry refers for. I2 bans `duty` because a duty list is work direction — a registry
 * that tells a provider what to do on a given day is directing them, which is the line
 * the whole model stands on. The statute's name for the care itself is the opposite kind
 * of word, and a ruleset that refused it would mean the assignment register could not
 * name the section it implements, or say which referrals § 1812.529 reaches.
 *
 * Narrow on purpose, and the narrowness is the only thing that makes it safe: an
 * exemption is a hole, and a hole wide enough to admit `dutyChecklist` is the one that
 * would matter. Each entry must be a multi-word phrase containing the term it excuses,
 * and the term is excused only where the whole phrase is present, in that order.
 * `tests/invariants.test.ts` fails if an entry is a bare word.
 */
export const IDENTIFIER_EXEMPT_PHRASES = [
  'private duty nursing',
  'private-duty nursing',
  /*
   * `node_modules`. I1 forbids "training modules", and the alternation carries the bare
   * word, so every directory walk in this repository — three of them — was a violation.
   * This is the phrase mechanism doing exactly what it was built for: the term is excused
   * where the whole phrase is present and nowhere else, so `training_modules` is still a
   * hit and `node_modules` is not.
   */
  'node_modules',
];

/** True where the term at `index` sits inside one of the exempt phrases. */
function insideExemptPhrase(text, index, term) {
  const lower = text.toLowerCase();
  const needle = term.toLowerCase();
  for (const phrase of IDENTIFIER_EXEMPT_PHRASES) {
    const offset = phrase.indexOf(needle);
    if (offset < 0) continue;
    const start = index - offset;
    if (start < 0) continue;
    if (lower.slice(start, start + phrase.length) === phrase) return true;
  }
  return false;
}

/**
 * The files whose job is to NAME the forbidden identifiers, in order to forbid them.
 *
 * WHY THIS EXISTS. `ccn-lint` is cited by I1 and I9 as the CI gate, and CCN-core — the
 * repository that owns the schema, and therefore the only place a forbidden TABLE can be
 * created — never ran it. Running it is what turned up why: the lint is red on this
 * repository, and every hit is a file that exists to refuse these names. The gate tests
 * list `training%`, `coaching%` and `badge%` in their SQL; this module lists all of them
 * in its rules. A ruleset that cannot be written down is a ruleset nobody can run.
 *
 * It is an allow-list of exact paths rather than a pattern, and `tests/invariants.test.ts`
 * checks two things about each entry: the file exists, and it mentions INVARIANTS.md. So
 * an entry added to quieten a real violation has to be a file that argues for itself,
 * and an entry left behind after a rename fails rather than silently widening.
 */
export const IDENTIFIER_GATE_FILES = [
  // The two documents that state the rules. I16's § 4 table quotes "licensed and bonded"
  // as copy § 1812.5095(i)–(j) forbids, and the README quotes "employee" in the sentence
  // explaining that providers are never one. Both are the same category as a gate test:
  // a rule written down has to contain the thing it refuses.
  'INVARIANTS.md',
  'README.md',
  'src/lint/forbidden.mjs',
  'src/lint/run.mjs',
  'tests/invariants.test.ts',
  'tests/rls.test.ts',
  /*
   * R21's own tests, which assert that the live WordPress site's four worst claims are
   * recognised as promises — so the file has to contain "fully insured" and "the best
   * rates" in order to refuse them. Caught by this very lint on the commit that added
   * them, which is the gate working on its author.
   */
  'tests/claimLiterals.test.ts',
  /*
   * R22's own tests, which have to contain `MedicalBusiness`, `HomeHealthCareService`
   * and the rest in order to assert they are refused. Same category.
   */
  'tests/schemaType.test.ts',
];

/** True for a file that names these terms in order to forbid them. */
export function isIdentifierGateFile(relativePath) {
  return IDENTIFIER_GATE_FILES.includes(relativePath.split('\\').join('/'));
}

export const FORBIDDEN_IDENTIFIERS = IDENTIFIER_RULES.map(({ alternation, invariant }) => ({
  pattern: new RegExp(`(?:^|[^a-zA-Z])(${longestFirst(alternation)})`, 'gi'),
  invariant,
}));

/**
 * Every forbidden identifier in `text`, as {index, match, invariant}.
 *
 * The trailing boundary is checked here rather than as a lookahead, because the patterns
 * carry the `i` flag for the term itself and under that flag `(?![a-z])` would reject an
 * uppercase letter too — which is precisely the camelCase case this is meant to catch.
 * A following lowercase letter means the term is part of a longer word (`multitasking`),
 * so it is not a hit; anything else (`taskList`, `task_list`, `tasks `) is.
 */
export function findIdentifierHits(text) {
  const hits = [];
  for (const { pattern, invariant } of FORBIDDEN_IDENTIFIERS) {
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(text)) !== null) {
      const term = m[1];
      const after = text[m.index + m[0].length];
      if (after !== undefined && after >= 'a' && after <= 'z') continue;
      const index = m.index + m[0].length - term.length;
      if (insideExemptPhrase(text, index, term)) continue;
      hits.push({ index, match: term, invariant });
    }
  }
  return hits;
}

/**
 * Every text file under a linted root, not every file the build happens to compile.
 *
 * `.txt` was missing, and the gap had the shape this ruleset keeps finding: the set was
 * written from the extensions the apps were made of, so a directory of plain text
 * dropped into `app/`, `components/`, `content/` or `lib/` was unlinted — and the first
 * thing anybody put there was the statutory source transcriptions, the files whose whole
 * job is to hold wording the § 1812.5095(i)–(j) advertising bans must still reach.
 * `.txt` and `.md` are prose and skip the comment scanner; see `stripComments`.
 */
export const LINTED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.md', '.txt', '.json', '.sql',
]);

/*
 * R22's lists, re-exported from the lint entry point.
 *
 * `package.json` maps `./lint` to this file, so an application importing
 * `FORBIDDEN_SCHEMA_TYPES` from `@h-hallows/core/lint` was getting `undefined` and a
 * test asserting over it failed with "not iterable". Re-exported here rather than adding
 * a second export path: there is one lint entry point and it should carry the whole
 * ruleset.
 */
export {
  FORBIDDEN_SCHEMA_TYPES, PERMITTED_SCHEMA_TYPES, findSchemaTypeHits,
} from './schemaType.mjs';
