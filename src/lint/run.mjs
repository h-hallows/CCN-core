#!/usr/bin/env node
/**
 * ccn-lint — the I9 build gate.
 *
 *   ccn-lint ./app ./components ./content
 *
 * Reads only text that can reach a human: string literals, template literals and JSX
 * text. Comments are stripped first, deliberately — the statutory words belong in
 * comments explaining why the rule exists, and flagging those would push the explanation
 * out of the code.
 *
 * Exits 1 on a hit, with file and line.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import {
  copyTermsFor, EMPLOYEE_TERM, findIdentifierHits, isIdentifierGateFile, isStatutoryPath,
  LINTED_EXTENSIONS,
} from './forbidden.mjs';
import { findClaimLiteralHits } from './claimLiterals.mjs';
import { findSchemaTypeHits } from './schemaType.mjs';
import { CLAIMS } from '../claims/registry.mjs';

const ROOT = process.cwd();
const argv = process.argv.slice(2);

/**
 * THE R21 RATCHET, and why this is a flag rather than a severity.
 *
 * Introducing a heuristic rule to a repository that already has copy in it has three
 * usual answers, and two of them are bad. Fail the build: a red CI on the day the rule
 * ships, and somebody deletes the rule rather than rewriting forty paragraphs of
 * marketing in an afternoon. Warn: the count is printed, nobody reads it, and the number
 * grows — which is how the lint in this repository came to have never run at all.
 *
 * So: a baseline that may not be exceeded. `--claims-max 43` means "there are
 * forty-three unregistered claims today, and a forty-fourth fails the build". New copy
 * carries its claim or does not ship; the backlog is a number in a package script that
 * only goes down, and the lint says so when it drops.
 *
 * AND R21 RUNS ONLY WHEN THE FLAG IS PRESENT, which is the other thing measuring it
 * taught. Pointed at the operator console it returned eighteen hits — "Every live case
 * has at least two eligible alternates", "Every referred provider has complete registry
 * paperwork on file" — and every one of them is a screen describing its own check to the
 * one operator who reads it. The console has no public surface and makes no
 * advertisement; R21 is about what a stranger is promised.
 *
 * So a repository opts in by passing `--claims-max`, and the public platform's
 * `package.json` carries it with its baseline. `CCN-external: tests/claims.test.ts`
 * asserts the flag is still in that script, because opting in and then quietly dropping
 * the flag would be the one way to turn this off without touching a rule.
 */
const maxFlag = argv.indexOf('--claims-max');
const CLAIMS_MAX = maxFlag === -1 ? 0 : Number(argv[maxFlag + 1]);
const targets = maxFlag === -1
  ? argv
  // The flag and its value, and nothing else: filtering on `i !== maxFlag + 1` alone
  // dropped the first target whenever the flag was absent, because -1 + 1 is 0.
  : argv.filter((_, i) => i !== maxFlag && i !== maxFlag + 1);

if (maxFlag !== -1 && !Number.isFinite(CLAIMS_MAX)) {
  console.error('ccn-lint: --claims-max needs a number');
  process.exit(2);
}

if (targets.length === 0) {
  console.error('usage: ccn-lint <dir> [dir...]');
  process.exit(2);
}

/**
 * Strip comments without disturbing string contents. A hand-rolled scan rather than a
 * regex, because `'https://x'` and `"/* not a comment *\/"` both defeat the regex version.
 */
function stripComments(source, ext) {
  /*
   * Prose has no comment syntax, and pretending it does is worse than doing nothing: a
   * bare `https://…` in a plain-text file reads as the start of a line comment, so the
   * scanner would silently drop the rest of every line that carried a URL — and the
   * statutory source files under `content/statutory/sources/` carry the Legislative
   * Counsel URL they were transcribed from on purpose.
   */
  if (ext === '.md' || ext === '.txt') return source;
  let out = '';
  let i = 0;
  const n = source.length;
  let state = 'code';
  let quote = '';

  while (i < n) {
    const c = source[i];
    const next = source[i + 1];

    if (state === 'code') {
      if (c === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (ext === '.sql' && c === '-' && next === '-') { state = 'line'; i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') { state = 'string'; quote = c; out += c; i++; continue; }
      out += c; i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; }
      i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && next === '/') { state = 'code'; i += 2; continue; }
      if (c === '\n') out += '\n';                    // keep line numbers honest
      i++; continue;
    }
    // state === 'string'
    if (c === '\\') { out += c + (next ?? ''); i += 2; continue; }
    if (c === quote) { state = 'code'; quote = ''; out += c; i++; continue; }
    out += c; i++; continue;
  }
  return out;
}

function walk(dir, acc = []) {
  let entries;
  try { entries = readdirSync(dir); } catch { return acc; }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.next' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (LINTED_EXTENSIONS.has(extname(name))) acc.push(full);
  }
  return acc;
}

function locate(text, index) {
  const upto = text.slice(0, index);
  return { line: upto.split('\n').length, col: index - upto.lastIndexOf('\n') };
}

const findings = [];
/** R21 in editorial content: printed with a count, never a build failure. */
const warnings = [];
/** R21 under app/ and components/: counted against the baseline. */
const claimFindings = [];

for (const target of targets) {
  for (const file of walk(resolve(ROOT, target))) {
    const ext = extname(file);
    const raw = readFileSync(file, 'utf8');
    const text = stripComments(raw, ext);
    const haystack = text.toLowerCase();

    const rel = relative(ROOT, file);
    /*
     * A gate file is exempt from BOTH rulesets, and the copy half is the half that makes
     * the point: `tests/invariants.test.ts` feeds this lint "fully insured" and
     * "state-approved" on purpose, because a test that asserts forbidden copy is refused
     * has to contain the copy. Exempting the identifiers and not the copy would have left
     * the lint red on the repository that owns the rules — which is how it came to never
     * be run at all.
     */
    const terms = isIdentifierGateFile(rel) ? [] : copyTermsFor(rel);

    for (const phrase of terms) {
      let from = 0;
      for (;;) {
        const at = haystack.indexOf(phrase, from);
        if (at === -1) break;
        const { line, col } = locate(text, at);
        findings.push({
          file: rel, line, col, invariant: 'I9',
          message: phrase === EMPLOYEE_TERM
            ? `forbidden copy "${phrase}" — permitted only inside the statutory texts`
            : `forbidden copy "${phrase}" — providers are referred providers`,
        });
        from = at + phrase.length;
      }
    }

    /*
     * Documentation names what it forbids, and the statutory texts quote the statute.
     *
     * `.json` joins them, because a JSON file cannot declare a database identifier or a
     * label a household reads — and `tsconfig.json`'s `"module"` compiler option is the
     * proof: it was three of the violations that kept this lint from ever being run over
     * this repository. The copy rules above still apply to JSON, since a package
     * description can say "our nurses".
     *
     * The gate files are the other half: the tests that list these names in SQL in order
     * to assert no table or column carries one.
     */
    /*
     * R21 — AN ASSERTION ABOUT THE SERVICE COMES FROM THE CLAIMS REGISTER.
     *
     * TWO SEVERITIES, AND THE SPLIT IS MEASURED RATHER THAN CHOSEN. Run over the public
     * platform the first time, this rule found 141 sentences in 36 files. Thirty of them
     * are on the pages a buyer reads — and one was a response-time promise, "we aim to
     * call back within the hour and put names forward the same day", published with
     * nothing measuring it, which is the exact defect work order 04 was written about.
     * The other hundred-odd are long-form editorial prose in `content/crossed/`, the ten
     * curated area pages, where first-person sentences are the writing rather than the
     * claims.
     *
     * So: an ERROR under `app/` and `components/`, which is where a claim renders and
     * where drift arrives; a WARNING under `content/`, counted and printed, because
     * registering or rewriting a hundred paragraphs is a writer's task and a rule that
     * turns it into a red build on the day it ships is a rule somebody deletes. The
     * backlog is visible either way, which is the difference between a warning and
     * silence.
     */
    /*
     * SCOPED TO WHAT A READER SEES, which the first run of this rule made unavoidable:
     * pointed at the whole of core it flagged twenty test NAMES — `it('refuses every
     * shorter way of asking the same question')` reads exactly like a claim and is not
     * copy at all. A rule that fires on test titles is a rule nobody keeps.
     *
     * So R21 applies to `app/`, `components/` and `content/` and nowhere else, which is
     * also what work order 04 § T44 specifies. The copy and identifier rules above keep
     * their own wider scope: those are exact strings, and a forbidden word in a test
     * title is still a forbidden word somebody will copy onto a page.
     */
    const rendersToAReader = /(^|\/)(app|components|content)\//.test(rel);
    if (maxFlag !== -1 && rendersToAReader && !/\.test\.[jt]sx?$/.test(rel)
        && (ext === '.tsx' || ext === '.ts' || ext === '.mdx')) {
      const editorial = rel.startsWith('content/') || rel.includes('/content/');
      for (const hit of findClaimLiteralHits(raw, { claims: CLAIMS })) {
        const finding = {
          file: rel, line: hit.line, col: 1, invariant: 'R21',
          message: `unregistered ${hit.kind}: "${hit.match}" — ${hit.why}`,
        };
        /*
         * A PROMISE IS ALWAYS AN ERROR, in editorial content as much as on a page: an
         * interval or a universal is what § 1812.533(b)(1) attaches to, and a backlog is
         * not a reason to publish one. A statement of practice is ratcheted.
         */
        if (hit.kind === 'promise') findings.push(finding);
        else if (editorial) warnings.push(finding);
        else claimFindings.push(finding);
      }
    }

    /*
     * R22 — no structured data declares this business a medical anything. Always an
     * error, in every repository, with no flag to opt in and no baseline: a
     * `MedicalBusiness` node is a machine-readable § 1812.533(b)(4) violation, and the
     * reason the rule exists is that schema gets added by plugins and contractors who
     * have read none of this. There is nothing to ratchet.
     */
    if (!isIdentifierGateFile(rel)) {
      for (const hit of findSchemaTypeHits(text)) {
        const { line, col } = locate(text, hit.index);
        findings.push({
          file: rel, line, col, invariant: 'R22',
          message: `schema @type "${hit.match}" — ${hit.why}`,
        });
      }
    }

    if (ext === '.md' || ext === '.txt' || ext === '.json'
        || isStatutoryPath(rel) || isIdentifierGateFile(rel)) continue;
    for (const hit of findIdentifierHits(text)) {
      const { line, col } = locate(text, hit.index);
      findings.push({
        file: rel, line, col, invariant: hit.invariant,
        message: `forbidden identifier "${hit.match}" — see ${hit.invariant} in INVARIANTS.md`,
      });
    }
  }
}

/*
 * Warnings print whether or not anything failed, and they print a COUNT first. A list of
 * a hundred lines scrolls past; a number that went from 141 to 138 is something somebody
 * can work against.
 */
/*
 * The ratchet. Over the baseline is a failure that names the new ones; under it is a
 * message asking for the number to be lowered, which is how the backlog gets retired
 * rather than forgotten.
 */
if (claimFindings.length > CLAIMS_MAX) {
  const over = claimFindings.length - CLAIMS_MAX;
  console.error(
    `ccn-lint: ${claimFindings.length} unregistered claims under app/ and components/, `
    + `and the agreed maximum is ${CLAIMS_MAX} — ${over} too many.\n`
    + '  A sentence asserting something about the service is registered in CCN-core\n'
    + '  src/claims/registry.mjs with a binding and rendered from there, or it is\n'
    + '  deleted. There is no third option and no suppression comment.\n',
  );
  for (const f of claimFindings) findings.push(f);
} else if (claimFindings.length < CLAIMS_MAX) {
  console.log(
    `ccn-lint: ${claimFindings.length} unregistered claims under app/ and components/, `
    + `below the agreed maximum of ${CLAIMS_MAX}.\n`
    + `  Lower --claims-max to ${claimFindings.length} so the number cannot drift back up.`,
  );
} else if (CLAIMS_MAX > 0) {
  console.log(
    `ccn-lint: ${claimFindings.length} unregistered claims under app/ and components/, `
    + 'at the agreed maximum. A new one fails the build.',
  );
}

if (warnings.length > 0) {
  console.warn(
    `ccn-lint: ${warnings.length} unregistered claim`
    + `${warnings.length === 1 ? '' : 's'} in editorial content (R21, warning)\n`
    + '  Each is a sentence asserting something about the service with nothing bound to '
    + 'it.\n  Register it in CCN-core src/claims/registry.ts or rewrite it. This is a '
    + "writer's\n  task; it does not fail the build.\n",
  );
  for (const w of warnings.slice(0, 10)) {
    console.warn(`  ${w.file}:${w.line}  ${w.message.slice(0, 140)}`);
  }
  if (warnings.length > 10) console.warn(`  … and ${warnings.length - 10} more\n`);
}

if (findings.length === 0) {
  console.log(`ccn-lint: clean (I1, I2, I7, I8, I9, R21, R22) — ${targets.join(' ')}`);
  process.exit(0);
}

console.error(`ccn-lint: ${findings.length} violation${findings.length === 1 ? '' : 's'}\n`);
for (const f of findings) {
  console.error(`  ${f.file}:${f.line}:${f.col}  [${f.invariant}]  ${f.message}`);
}
console.error('\nThese are statutory invariants, not style rules. See INVARIANTS.md.');
process.exit(1);
