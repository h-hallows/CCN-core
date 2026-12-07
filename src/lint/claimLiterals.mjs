/**
 * R21 — a sentence that asserts something about this service comes from the register.
 *
 * WHY A HEURISTIC IS THE RIGHT SHAPE HERE, which is unusual for this codebase. Every
 * other rule in `forbidden.mjs` is a list of exact strings, because the thing being
 * refused is known: "fully insured" is always wrong. This rule refuses a CATEGORY —
 * an assertion about the service that nothing binds — and no list can enumerate those,
 * because the next one has not been written yet.
 *
 * So it is deliberately conservative, and the trade is stated rather than implied: it
 * catches long sentences in the first person that make a promise, and it misses short
 * ones and oblique ones. The goal is to catch DRIFT — a page acquiring a claim nobody
 * registered — and not to fight a writer over every line of copy. A rule that fires on
 * "We are open on Saturdays" gets switched off, and then it catches nothing at all.
 *
 * THE ESCAPE IS A CLAIM ID, NOT A SUPPRESSION. A flagged line is cleared by rendering
 * `<Claim id="…" />` instead of the literal, or by naming the claim in a pragma above it:
 *
 *   {/* claim:screening.board-verified *\/}
 *
 * The pragma exists because some sentences genuinely cannot be a component — a `title`
 * in metadata, an `aria-label`, the text inside a template literal — and the id in the
 * pragma is checked against the register, so a pragma naming a claim that does not exist
 * is itself a failure. There is no bare `eslint-disable`-shaped escape, on purpose: the
 * point of the rule is that somebody had to decide what makes the sentence true.
 */

/**
 * The shapes that make a sentence a claim rather than prose.
 *
 * First person plural, universals, and promises. `within \d+` is there because the one
 * claim this register was built around is a response-time promise, and a number with a
 * unit after it is the most load-bearing kind of sentence a service can publish.
 */
const ASSERTION = /\b(we|our|all|every|always|never|guarantee|guaranteed|ensure|ensures|ensuring)\b/i;

/**
 * THE TWO TIERS, and the reason the rule has them.
 *
 * Measured over the public platform, a single severity could not work. Forty-three
 * sentences under `app/` and `components/` matched, and they are not one kind of thing:
 *
 *   "we aim to call back within the hour and put names forward the same day"
 *   "ensure total safety, compliance, and clinical competence"      (the live site)
 *
 * versus
 *
 *   "Tell us what is needed and we will call you back."
 *   "Somebody reads it. If it looks like a fit, we call you."
 *
 * The first pair are PROMISES: an interval or a universal, measurable, and the thing
 * § 1812.533(b)(1) attaches to. The second pair are a form saying it will reply, which
 * every contact form on earth says and which this business plainly intends. Treating
 * them the same means either letting a response-time promise through or fighting the
 * writer over "we will call you back" — and the second is how a rule gets deleted.
 *
 * So a promise is an error, always, with no baseline to hide behind. A statement of
 * practice counts against a baseline that may only go down.
 */
const PROMISE = new RegExp([
  // an interval, with or without a digit — "within the hour" is the one the platform
  // publishes three times, and it has no digit in it
  'within (?:the |a |an )?(?:hour|day|minute|week|month|\\d+)',
  'same (?:day|working day|afternoon)',
  '\\b(?:24/7|around the clock|day or night|any hour)\\b',
  'immediately|straight away|at once',
  /*
   * A WARRANTY OR A SUPERLATIVE, and NOT a bare universal. The first version of this
   * list carried `all|every|always|never`, and measured against the ten curated area
   * pages it flagged "a downstairs room that was never meant to be a bedroom" and "night
   * cover so the spouse can sleep, which is almost always the thing" — ordinary English
   * intensifiers in prose about somebody's house. A rule that calls those § 1812.533
   * promises is a rule the next writer turns off.
   *
   * What stays is the vocabulary of the four worst claims on the live site — "ensure
   * total safety, compliance, and clinical competence", "fully insured", "securing the
   * best rates" — plus the superlatives a price claim needs. A bare universal is still
   * caught by the practice tier, which is ratcheted rather than fatal.
   */
  '\\b(?:guarantee|guaranteed|guarantees|ensure|ensures|ensuring|fully|total(?:ly)? (?:safe|safety|compliance|competence)|best|cheapest|lowest|unbeatable)\\b',
].join('|'), 'i');

/** Below this, a sentence is a label or a heading rather than a claim. */
export const CLAIM_MIN_LENGTH = 40;

/**
 * A statement about THIS request, which is not a claim about the service.
 *
 * MEASURED, NOT GUESSED. The first run of this rule over the public platform returned
 * twenty errors in `app/` and `components/`, and about half were operational microcopy:
 * "We could not take that just now. Please call us instead", "This has not saved yet",
 * "Temporarily unavailable. Please call us and we will send it to you." Each is a
 * first-person sentence over forty characters containing "we", and none of them is a
 * claim — they describe what just happened to one person's form.
 *
 * Registering an error message as a claim would be absurd, and leaving the rule to flag
 * them would be the "fighting the writer" failure the heuristic is supposed to avoid. So
 * a failure statement is excluded by its own vocabulary, which is small and stable: the
 * words a page uses when something has gone wrong.
 *
 * What is NOT excluded, deliberately, is a promise about what happens next — "we will
 * call you back, usually within the hour" is a response-time claim whether it appears in
 * a hero or in an API response body, and the platform publishes three of those.
 */
const FAILURE_MICROCOPY =
  /\b(could not|couldn'?t|cannot|can'?t|unavailable|not saved|try again|went wrong|no longer valid|temporarily|is down|unreachable|failed)\b/i;

/**
 * Example text in a form field, which is the household's words rather than the
 * registry's.
 *
 * `components/HouseholdProfile.tsx` carries "If she is unsettled at 3am it is almost
 * always her hip, not confusion" as a placeholder — a model answer showing a family what
 * kind of detail helps. It contains "always", it is long, and it is an assertion about
 * somebody's mother rather than about the service. Matched on the line's own attribute
 * rather than on the sentence, because the sentence is indistinguishable from prose and
 * the attribute is not.
 */
const EXAMPLE_PROP = /\b(placeholder|example|examples|hint|sample)\s*[=:]/i;

/**
 * A class list, which is not a sentence.
 *
 * `components/Documents.tsx` carries `"mt-0.5 break-all font-mono text-[0.625rem]"`, and
 * `break-all` matched the universal `all` on a word boundary. Tailwind strings are long,
 * quoted, and full of English fragments; prose is not full of hyphens, colons and
 * digits. Measured on the console, where this was two of eighteen hits.
 */
function looksLikeClassList(sentence) {
  const tokens = sentence.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return false;
  if (/[.,!?;]\s|[.!?]$/.test(sentence)) return false;
  const codey = tokens.filter((t) => /[-:[\]/]|\d/.test(t)).length;
  return codey / tokens.length > 0.4;
}

/** `{/* claim:some.id *\/}` — one or more ids on one pragma. */
const PRAGMA = /claim:([a-z][a-z0-9]*(?:\.[a-z0-9-]+)+)/g;

/**
 * Strings in JSX text position, plus the handful of attributes that reach a reader.
 *
 * Reading the source as text rather than parsing it, which is the same decision
 * `forbidden.mjs` makes and for the same reason: the lint runs over three repositories
 * with two file extensions and no shared build, and a parser that disagrees with the
 * compiler about one of them is a rule that fires in the wrong place.
 */
function* candidateLines(text) {
  const lines = text.split('\n');
  let inBlockComment = false;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    let line = raw;

    // Comments are not copy. The explanation of a rule must never be caught by it.
    if (inBlockComment) {
      const close = line.indexOf('*/');
      if (close === -1) continue;
      inBlockComment = false;
      line = line.slice(close + 2);
    }
    const open = line.indexOf('/*');
    if (open !== -1) {
      const close = line.indexOf('*/', open + 2);
      if (close === -1) { inBlockComment = true; line = line.slice(0, open); }
      else line = line.slice(0, open) + line.slice(close + 2);
    }
    line = line.replace(/\/\/.*$/, '');
    if (!line.trim()) continue;

    yield { number: i + 1, line, raw };
  }
}

/**
 * Every claim id named in a pragma anywhere in the file, and the lines they are on.
 *
 * File-scoped rather than line-scoped: a pragma sits above the sentence it clears, and
 * counting how many lines above is a rule about formatting. What matters is that
 * somebody named a claim in the file that renders the sentence, and that the claim
 * exists.
 */
function pragmaIds(text) {
  const ids = new Set();
  for (const m of text.matchAll(PRAGMA)) ids.add(m[1]);
  return ids;
}

/**
 * @param {string} text the file's source
 * @param {{ claims: readonly { id: string, text: string }[] }} register
 * @returns {{ line: number, match: string, why: string }[]}
 */
export function findClaimLiteralHits(text, register) {
  const known = new Set(register.claims.map((c) => c.id));
  const registered = register.claims.map((c) => normalise(c.text));
  const named = pragmaIds(text);

  /** @type {{ line: number, match: string, why: string }[]} */
  const hits = [];

  // A pragma naming a claim that does not exist is its own failure: it reads as cleared
  // and clears nothing, which is worse than no pragma at all.
  for (const id of named) {
    if (!known.has(id)) {
      hits.push({
        line: lineOf(text, `claim:${id}`),
        kind: 'promise',
        match: `claim:${id}`,
        why: `no claim is registered as "${id}". A pragma naming a claim that does not `
          + 'exist reads as cleared and clears nothing.',
      });
    }
  }
  /*
   * A PRAGMA CLEARS PRACTICE, NEVER A PROMISE, and the first version of this got that
   * wrong: it returned here, before the scan, so a file with one pragma had its measurable
   * promises cleared along with its prose. That is the one thing no escape may do — an
   * interval or a warranty is what § 1812.533(b)(1) attaches to, and "I named a claim
   * elsewhere in this file" is not an answer to it.
   *
   * The clear is FILE-WIDE for practice-tier sentences, which is coarse and deliberate.
   * A page whose every section elaborates a registered claim — the terms page is the case
   * — would otherwise need a pragma per paragraph, and line-proximity rules are a thing
   * about formatting rather than about claims. The trade is stated so the next person
   * knows it is a trade: one comment turns off the prose check for one file, and the
   * promise check cannot be turned off at all.
   */
  const pragmaClearsPractice = named.size > 0;

  /** Everything a reader sees: quoted strings line by line, then JSX text as a whole. */
  const candidates = [];
  for (const { number, line } of candidateLines(text)) {
    if (EXAMPLE_PROP.test(line)) continue;
    for (const literal of stringsIn(line)) candidates.push({ number, sentence: literal });
  }
  /*
   * Comments are stripped for the JSX pass too, and separately, because `candidateLines`
   * works line by line and the paragraphs this pass reads span lines. Without it the
   * long explanatory comments in these pages — which quote the sentences they are about
   * — would be read as copy.
   */
  const stripped = text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^\s*\/\/.*$/gm, '');
  for (const { sentence, index } of jsxText(stripped)) {
    candidates.push({ number: stripped.slice(0, index).split('\n').length, sentence });
  }

  for (const { number, sentence: raw } of candidates) {
    {
      const sentence = raw.trim();
      if (sentence.length < CLAIM_MIN_LENGTH) continue;
      if (!ASSERTION.test(sentence)) continue;
      if (FAILURE_MICROCOPY.test(sentence)) continue;
      if (looksLikeClassList(sentence)) continue;
      // Already the register's own words, rendered from it or copied from it.
      if (registered.some((r) => r.includes(normalise(sentence)))) continue;
      const promise = PROMISE.test(sentence);
      if (!promise && pragmaClearsPractice) continue;
      hits.push({
        line: number,
        kind: promise ? 'promise' : 'practice',
        match: sentence.length > 90 ? `${sentence.slice(0, 87)}…` : sentence,
        why: promise
          ? 'this is a measurable promise — an interval, a universal or a warranty — and '
            + 'no registered claim carries it. Civil Code § 1812.533(b)(1) attaches to '
            + 'it the moment it is published. Register it in CCN-core '
            + 'src/claims/registry.mjs with a binding that supports it, or delete it.'
          : 'this reads as a claim about the service and no registered claim carries '
            + 'it. Register it in CCN-core src/claims/registry.mjs with a binding and '
            + 'render <Claim id="…" />, or name the claim in a {/* claim:<id> */} '
            + 'pragma.',
      });
    }
  }
  return hits;
}

/** Quoted strings on one line, long enough to be prose. */
function* stringsIn(line) {
  // Single, double and template, non-greedy and without escapes — a prose sentence does
  // not contain an escaped quote often enough to matter, and a regex that handles them
  // is a regex nobody can read.
  for (const m of line.matchAll(/'([^'\\]{20,})'|"([^"\\]{20,})"|`([^`\\$]{20,})`/g)) {
    yield m[1] ?? m[2] ?? m[3] ?? '';
  }
}

/**
 * JSX text, WHICH IS USUALLY NOT ON ONE LINE, and that mattered more than it sounds.
 *
 * The first version of this rule scanned line by line and matched `>text<` within a
 * single line. Almost no prose in these applications is written that way — a paragraph
 * in a JSX page is wrapped across four or five lines between its tags — so the rule was
 * reading the quoted strings and the one-line labels and missing the actual copy. It
 * found 141 sentences and the pages have far more than that.
 *
 * Caught by adding three paragraphs to the privacy notice and watching the count not
 * move. A rule whose number does not change when you add copy it is supposed to read is
 * not measuring anything.
 *
 * So this scans the whole document across newlines, between a `>` and a `<` with no
 * braces in between — braces mean an expression, and an expression is not a literal.
 * Whitespace is collapsed so a sentence wrapped over four lines is one sentence.
 */
function* jsxText(text) {
  for (const m of text.matchAll(/>([^<>{}]{20,})</gs)) {
    const sentence = (m[1] ?? '').replace(/\s+/g, ' ').trim();
    if (sentence.length >= 20) yield { sentence, index: m.index ?? 0 };
  }
}

function normalise(s) {
  return s.replace(/\s+/g, ' ').replace(/[‘’]/g, "'").trim().toLowerCase();
}

function lineOf(text, needle) {
  const index = text.indexOf(needle);
  if (index === -1) return 1;
  return text.slice(0, index).split('\n').length;
}
