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
const ASSERTION = /\b(we|our|all|every|always|never|guarantee|guaranteed|ensure|ensures|ensuring|within \d+)\b/i;

/** Below this, a sentence is a label or a heading rather than a claim. */
export const CLAIM_MIN_LENGTH = 40;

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
        match: `claim:${id}`,
        why: `no claim is registered as "${id}". A pragma naming a claim that does not `
          + 'exist reads as cleared and clears nothing.',
      });
    }
  }
  // Any pragma in the file clears the file's prose: the writer has said which claim the
  // page is rendering, and that is the decision this rule exists to force.
  if (named.size > 0) return hits;

  for (const { number, line } of candidateLines(text)) {
    for (const literal of stringsIn(line)) {
      const sentence = literal.trim();
      if (sentence.length < CLAIM_MIN_LENGTH) continue;
      if (!ASSERTION.test(sentence)) continue;
      // Already the register's own words, rendered from it or copied from it.
      if (registered.some((r) => r.includes(normalise(sentence)))) continue;
      hits.push({
        line: number,
        match: sentence.length > 90 ? `${sentence.slice(0, 87)}…` : sentence,
        why: 'this reads as a claim about the service and no registered claim carries '
          + 'it. Register it in CCN-core src/claims/registry.ts with a binding and '
          + 'render <Claim id="…" />, or name the claim in a {/* claim:<id> */} pragma.',
      });
    }
  }
  return hits;
}

/** JSX text between tags, and quoted strings long enough to be prose. */
function* stringsIn(line) {
  // Quoted strings, single, double and template, non-greedy and without escapes —
  // a prose sentence does not contain an escaped quote often enough to matter, and a
  // regex that handles them is a regex nobody can read.
  for (const m of line.matchAll(/'([^'\\]{20,})'|"([^"\\]{20,})"|`([^`\\$]{20,})`/g)) {
    yield m[1] ?? m[2] ?? m[3] ?? '';
  }
  // JSX text: between a > and a <, with no braces, which is what a reader sees.
  for (const m of line.matchAll(/>([^<>{}]{20,})</g)) yield m[1] ?? '';
}

function normalise(s) {
  return s.replace(/\s+/g, ' ').replace(/[‘’]/g, "'").trim().toLowerCase();
}

function lineOf(text, needle) {
  const index = text.indexOf(needle);
  if (index === -1) return 1;
  return text.slice(0, index).split('\n').length;
}
