/**
 * The claims register, and the gate that refuses a build when a claim cannot be supported.
 *
 * WHAT THIS IS FOR, in one case. The live WordPress property says, in one paragraph,
 * *"to ensure total safety, compliance, and clinical competence"*, *"fully insured"*,
 * *"securing the best rates"* and *"we verify active California state licenses"*. The
 * first three are false advertising. The fourth is true, creditable and the best thing
 * the business does — and no reader can tell them apart, because nothing on the page
 * distinguishes a sentence bound to a record from a sentence bound to nothing.
 *
 * A word list cannot make that distinction either. It can refuse "total safety"; it
 * cannot notice that "we verify licences" became false in the month the verifications
 * stopped. The register can, because the sentence is bound to the § 1812.528 inspection
 * record and goes dark when the record does.
 *
 * THE TESTS BELOW ARE IN TWO HALVES. The register's own hygiene — ids, one sentence per
 * claim, nothing in the register that the forbidden-sentence lint would refuse on a page
 * — and the gate's behaviour, driven with stub resolvers so each failure mode is
 * exercised rather than reasoned about.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertClaims, CLAIMS, claim, claimsOn, describeResult, INVARIANT_TEST_IDS,
  resolveClaims, withheldClaims, type Claim, type ClaimResolvers,
} from '../src/claims';
import {
  FORBIDDEN_COPY, findIdentifierHits, NEVER_ALLOWED,
} from '../src/lint/forbidden.mjs';
import { MEASURES } from '../src/domain/responseTime';

const ROOT = join(import.meta.dirname, '..');

/** Resolvers that say yes to everything. Each test spoils the one thing it is about. */
function fine(over: Partial<ClaimResolvers> = {}): ClaimResolvers {
  return {
    countRecords: async () => 5,
    measure: async () => ({ value: 12, ageDays: 3 }),
    testExists: async () => true,
    readText: async () => 'Civ. Code § 1812.5095(h) — a nurses’ registry only.',
    ...over,
  };
}

const sample: Claim = {
  id: 'test.sample',
  text: 'A sentence somebody would read on a page.',
  kind: 'recorded',
  exposure: ['Civ. Code § 1812.533(b)(1)'],
  binding: { via: 'records', table: 'credentials', predicate: 'true', minRows: 1 },
  surfaces: ['/'],
  review: 'monthly',
  owner: 'operator',
};

describe('the register itself', () => {
  it('has claims in it, so every assertion below is about something', () => {
    expect(CLAIMS.length).toBeGreaterThanOrEqual(5);
  });

  it('gives every claim a unique dotted id', () => {
    const ids = CLAIMS.map((c) => c.id);
    expect(new Set(ids).size, 'two claims share an id').toBe(ids.length);
    for (const id of ids) expect(id, id).toMatch(/^[a-z][a-z0-9]*(\.[a-z0-9-]+)+$/);
  });

  it('says each sentence once, and nowhere twice', () => {
    /*
     * The rule that makes the register load-bearing: a claim's text is the only place
     * that sentence exists. Two claims with the same text are two places to edit and one
     * place somebody will forget.
     */
    const texts = CLAIMS.map((c) => c.text.trim());
    expect(new Set(texts).size, 'two claims carry the same sentence').toBe(texts.length);
    for (const c of CLAIMS) {
      expect(c.text.trim(), `${c.id} does not end in a full stop`).toMatch(/[.!?]$/);
      expect(c.text.length, `${c.id} is too long to be one claim`).toBeLessThan(260);
    }
  });

  it('cites a provision for every claim', () => {
    for (const c of CLAIMS) {
      expect(c.exposure.length, `${c.id} cites nothing`).toBeGreaterThan(0);
      for (const e of c.exposure) {
        expect(e, `${c.id}: "${e}" is not a citation`).toMatch(/§\s*\d|§ \d/);
      }
    }
  });

  it('contains nothing the lint would refuse on a page', () => {
    /*
     * The register is not a loophole, and it would be the best hiding place for a banned
     * sentence in the repository — it reads like configuration rather than copy.
     *
     * This caught its own author within the hour. The § 1812.5095(h) claim first read
     * "We are not a home health agency, a licensed clinic, or an employer of the people
     * we refer", and `ccn-lint` rejected it on I9: "home health" is forbidden copy
     * outside a statutory path. Both halves of the ruleset are checked here for that
     * reason — the identifiers AND the copy terms.
     */
    for (const c of CLAIMS) {
      const hits = findIdentifierHits(c.text);
      expect(
        hits.map((h) => `${h.match} (${h.invariant})`),
        `${c.id}'s sentence contains language the lint forbids on a page`,
      ).toEqual([]);

      const lower = c.text.toLowerCase();
      const copy = [...NEVER_ALLOWED, ...FORBIDDEN_COPY]
        .filter((term) => lower.includes(term.toLowerCase()));
      expect(
        copy,
        `${c.id}'s sentence contains copy the lint forbids on a page`,
      ).toEqual([]);
    }
  });

  it('names a surface for each claim, and a surface is not only a route', () => {
    /*
     * A SURFACE WAS A ROUTE, AND T58 SHOWED THAT WAS TOO NARROW. The review request
     * template is a public sentence — the business telling a household what it does,
     * carrying the § 1812.5095(b)(1) "they work for you, not for us" statement — and it
     * is sent in an email. It never renders on a page.
     *
     * The tempting fix was to leave `surfaces` empty for it, which this check already
     * refused and was right to: a claim with no surface is a sentence nobody can find
     * again, and finding every place a claim appears is what the field is for. So the
     * vocabulary grew a second shape instead. `email:<name>` is a channel, and the
     * grammar is closed, so this cannot become a free-text note field.
     */
    for (const c of CLAIMS) {
      expect(c.surfaces.length, `${c.id} has no surface`).toBeGreaterThan(0);
      for (const s of c.surfaces) {
        expect(s, `${c.id}: "${s}" is not a route, "*", or an email:<name> channel`)
          .toMatch(/^(\*|\/[\w\-/[\]]*|email:[a-z][a-z0-9-]*)$/);
      }
    }
  });

  /*
   * And a claim that only ever goes out by email must not be rendered on a page by
   * accident. `claimsOn(path)` is what the advertising record uses to say which claims a
   * URL carried, and a channel claim appearing there would put an email's wording into
   * the § 1812.533(c) evidence for a web page.
   */
  it('keeps channel-only claims off every route', async () => {
    const { claimsOn } = await import('../src/claims/index');
    const channelOnly = CLAIMS.filter((c) => c.surfaces.every((s) => s.startsWith('email:')));
    expect(channelOnly.length, 'nothing is channel-only, so this asserts nothing')
      .toBeGreaterThan(0);
    for (const path of ['/', '/how-it-works', '/pricing', '/privacy', '/terms']) {
      const ids = claimsOn(path).map((c) => c.id);
      for (const c of channelOnly) {
        expect(ids, `${c.id} is an email template and rendered on ${path}`)
          .not.toContain(c.id);
      }
    }
  });

  it('ships a test-id manifest that matches its own suite, in both directions', () => {
    /*
     * FOUND BY RUNNING THE GATE, which is the only way this class of thing surfaces.
     * The public platform's build resolves a structural claim by looking for the test it
     * names — in its own `tests/` and in `node_modules/@h-hallows/core/tests`. The second
     * does not exist: this package's `files` field ships `src`, `migrations` and
     * `INVARIANTS.md`. Two claims failed the gate for a reason that was entirely about
     * packaging, and shipping the whole suite to answer "does this id exist" would have
     * been the wrong fix.
     *
     * So the ids are data in `src/claims/testIds.mjs`, and this is what stops the data
     * drifting from the tests. Both directions, because each failure is silent in its own
     * way: an id in the manifest that no test carries un-binds a sentence on a website,
     * and a test id this package uses that the manifest lacks fails an application's
     * build for no reason it can diagnose.
     */
    const suite = readdirSync(join(ROOT, 'tests'))
      .filter((f) => /\.test\.tsx?$/.test(f))
      .map((f) => readFileSync(join(ROOT, 'tests', f), 'utf8'))
      .join('\n');

    const missingFromSuite = INVARIANT_TEST_IDS.filter((id) => !suite.includes(id));
    expect(
      missingFromSuite,
      'the manifest names a test this suite does not carry, which un-binds a published '
      + 'sentence while every check here still passes',
    ).toEqual([]);

    /*
     * The reverse. An id is anything shaped like one of ours — `I5.`, `T61.` — appearing
     * in an `it(` or `describe(` title. Matched on the shape rather than on a list,
     * because a list of shapes is the thing that would drift next.
     */
    const used = new Set(
      [...suite.matchAll(/(?:it|describe)\(\s*['"`]((?:I|T)\d+\.[a-z0-9-]+)/g)]
        .map((m) => m[1]!),
    );
    const missingFromManifest = [...used].filter((id) => !INVARIANT_TEST_IDS.includes(id));
    expect(
      missingFromManifest,
      'this suite carries a bindable test id that the manifest does not list, so an '
      + 'application binding a claim to it would fail its own build',
    ).toEqual([]);
  });

  /**
   * The bindings whose test lives in a consuming repository rather than here, with the
   * reason for each one written down.
   *
   * WHY THIS LIST IS NOT AN ESCAPE HATCH, which is the obvious objection to it. A
   * structural claim binds to a fact about the system's construction, and some of those
   * facts are not facts about THIS package: whether the public site loads a third-party
   * script is a fact about the public site's source tree, and no test in core can see
   * that tree. The alternative is a claim with no binding, which is the thing the
   * register exists to refuse.
   *
   * What keeps it honest is that it is a closed list with a named repository, and the
   * build gate in the consuming application resolves the id for real — it searches its
   * own `tests/` directory and fails the build if the test is not there. So a test
   * renamed in the public repository stops that repository's build; an id invented here
   * and never written as a test anywhere stops it too. This list only says "do not look
   * for it in core", and the entry has to say where to look instead.
   */
  const BOUND_ELSEWHERE: Record<string, string> = {
    'T70.no-third-party':
      'CCN-external tests/noThirdParty.test.ts. The fact is the shape of that '
      + 'repository\'s own source tree — no script element with a src, no fetch or beacon '
      + 'to an absolute URL, no image or frame from another origin, anywhere under app/, '
      + 'components/ or lib/ — and nothing in this package can see that tree. The '
      + 'public build resolves the id against its own suite and fails without it.',
  };

  it('resolves every `test` binding to a test that exists in this suite', async () => {
    /*
     * The binding a structural claim rests on. `src/claims/registry.ts` names test ids
     * as strings, which is what keeps the register inspectable — and a string reference
     * to a test that was renamed is exactly the kind of rot this file is about. The ids
     * live in the tests' own names, so this sweep is the same question the build gate
     * asks.
     */
    const suite = readdirSync(join(ROOT, 'tests'))
      .filter((f) => /\.test\.tsx?$/.test(f))
      .map((f) => readFileSync(join(ROOT, 'tests', f), 'utf8'))
      .join('\n');
    /*
     * THE IDS AS TEST NAMES, NOT AS TEXT ANYWHERE IN THE SUITE — a tightening this file
     * needed and only revealed itself when the first exemption was written.
     *
     * `suite.includes(id)` was the check, and `suite` is every test file concatenated,
     * THIS one included. So an id mentioned in a comment, in a manifest, or in a string
     * somewhere satisfied it: a claim could be bound to a test that does not exist as
     * long as somebody had once typed its name. The first `BOUND_ELSEWHERE` entry passed
     * the binding check for exactly that reason, by quoting the id in its own
     * explanation.
     *
     * Matched on the `it(` / `describe(` title instead, which is the same shape the
     * manifest sweep above uses and the only place an id genuinely names a test.
     */
    const declared = new Set(
      [...suite.matchAll(/(?:it|describe)\(\s*['"`]((?:I|T)\d+\.[a-z0-9-]+)/g)]
        .map((m) => m[1]!),
    );
    const missing = CLAIMS
      .filter((c) => c.binding.via === 'test')
      .map((c) => ({ c, id: (c.binding as { testId: string }).testId }))
      .filter(({ id }) => !declared.has(id) && !(id in BOUND_ELSEWHERE))
      .map(({ c, id }) => `${c.id} -> ${id}`);
    expect(
      missing,
      'a structural claim names a test that does not exist. Either the test was renamed '
      + 'or the claim is an assertion about the system made by the people who could '
      + 'change it.',
    ).toEqual([]);

    /*
     * And the exemption cannot outlive its reason. An id that IS in this suite and also
     * listed as bound elsewhere means somebody wrote the test here after all and left
     * the entry behind — at which point the entry is a lie about where to look.
     */
    const stale = Object.keys(BOUND_ELSEWHERE).filter((id) => declared.has(id));
    expect(
      stale,
      'this id is listed as bound in another repository and is also in this suite. '
      + 'Remove the entry: it now says to look in the wrong place.',
    ).toEqual([]);

    /*
     * And it cannot be a list of ids nothing claims. An orphan entry is how a closed
     * list becomes an open one — somebody adds a name "for later" and the next person
     * reads the list as permission.
     */
    const bound = new Set(
      CLAIMS.filter((c) => c.binding.via === 'test')
        .map((c) => (c.binding as { testId: string }).testId),
    );
    expect(
      Object.keys(BOUND_ELSEWHERE).filter((id) => !bound.has(id)),
      'this id is exempted and no claim binds to it.',
    ).toEqual([]);
  });

  it('names a measurement that exists, for every measured claim', () => {
    /*
     * The other half of the string-reference cost. A `query` binding names a function by
     * string so the register stays inspectable; a name that no longer exists in the
     * measurement registry would resolve to nothing at build time, which is the one
     * failure a typo in a register like this can cause.
     */
    const unknown = CLAIMS
      .filter((c) => c.binding.via === 'query')
      .map((c) => ({ id: c.id, fn: (c.binding as { fn: string }).fn }))
      .filter(({ fn }) => !(fn in MEASURES))
      .map(({ id, fn }) => `${id} -> ${fn}`);
    expect(
      unknown,
      'a measured claim names a function that is not in MEASURES. Add it there, or the '
      + 'binding resolves to nothing and the build cannot tell a missing measurement '
      + 'from a failing one.',
    ).toEqual([]);
  });

  it('withholds the response-time claim until it is measured', () => {
    /*
     * The clearest test of whether the register is real. The work order recommends
     * publishing a response-time claim; the moment it is published § 1812.533(b)(1)
     * attaches to it, and a promise nobody measures is the same shape as "total safety".
     * So it is registered, and withheld, and `claimsOn` does not hand it to a page.
     */
    const withheld = withheldClaims().map((c) => c.id);
    expect(withheld).toContain('response.first-referral-24h');
    expect(claimsOn('/').map((c) => c.id)).not.toContain('response.first-referral-24h');
  });

  it('hands a page its claims, including the ones marked for every page', () => {
    const ids = claimsOn('/how-it-works').map((c) => c.id);
    expect(ids).toContain('screening.board-verified');
    expect(ids, 'a `*` claim must reach every route').toContain('model.no-direction');
    expect(claim('model.no-direction')?.kind).toBe('structural');
  });
});

describe('the gate', () => {
  it('passes when every binding resolves', async () => {
    /*
     * Zero records, deliberately. The register's only `records` claim is a UNIVERSAL —
     * "before we refer anyone, we inspect their licence" — bound to the absence of a
     * counterexample, so no rows is the state that satisfies it and five would fail it.
     * The stub's default of five is for the `minRows` fixtures below.
     */
    const report = await resolveClaims(CLAIMS, fine({ countRecords: async () => 0 }));
    expect(report.failures.map((f) => `${f.id}: ${f.why}`)).toEqual([]);
  });

  it('fails a universal that has a counterexample', async () => {
    /*
     * The other half of the shape, and the message matters as much as the failure: a
     * universal with a counterexample is not an unsupported claim, it is a FALSE one,
     * and a build log that says "needs 1 row" would send somebody to look for missing
     * data rather than at the rows that contradict the sentence.
     */
    const universal: Claim = {
      ...sample,
      id: 'test.universal',
      binding: {
        via: 'records', table: 'credentials',
        predicate: "type = 'rn_license' AND inspected_at IS NULL", maxRows: 0,
      },
    };
    const ok = await resolveClaims([universal], fine({ countRecords: async () => 0 }));
    expect(ok.failures).toEqual([]);

    const bad = await resolveClaims([universal], fine({ countRecords: async () => 2 }));
    expect(bad.failures[0]!.why).toMatch(/2 rows in credentials contradict this claim/);
    expect(bad.failures[0]!.why).toMatch(/it is false until those rows are put right/);
  });

  it('refuses a records binding that asserts nothing at all', async () => {
    // Neither bound set is a binding that passes for any count, which is worse than no
    // binding: it reads as checked.
    const vacuous = {
      ...sample, id: 'test.vacuous',
      binding: { via: 'records' as const, table: 'credentials', predicate: 'true' },
    };
    const report = await resolveClaims([vacuous], fine());
    expect(report.failures[0]!.why).toMatch(/asserts nothing/);
  });

  it('fails a recorded claim whose records are not there', async () => {
    const report = await resolveClaims([sample], fine({ countRecords: async () => 0 }));
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]!.why).toMatch(/has 0 rows/);
    // The sentence it names is the practice, so the message says the practice lapsed.
    expect(report.failures[0]!.why).toMatch(/lapsed/);
  });

  it('fails a recorded claim when the table cannot be read at all', async () => {
    // Distinguished from zero rows on purpose: one is a lapsed practice and the other is
    // a broken build, and sending somebody to the wrong one wastes the hour that matters.
    const report = await resolveClaims([sample], fine({ countRecords: async () => null }));
    expect(report.failures[0]!.why).toMatch(/could not read credentials/);
  });

  it('fails a measured claim that returns null', async () => {
    const measured = { ...sample, id: 'test.measured', kind: 'measured' as const,
      binding: { via: 'query' as const, fn: 'p50', nullable: false as const, staleAfterDays: 45 } };
    const report = await resolveClaims(
      [measured], fine({ measure: async () => ({ value: null, ageDays: null }) }));
    expect(report.failures[0]!.why).toMatch(/returned null/);
  });

  it('fails a measured claim whose newest datum is stale', async () => {
    const measured = { ...sample, id: 'test.stale', kind: 'measured' as const,
      binding: { via: 'query' as const, fn: 'p50', nullable: false as const, staleAfterDays: 45 } };
    const report = await resolveClaims(
      [measured], fine({ measure: async () => ({ value: 12, ageDays: 60 }) }));
    expect(report.failures[0]!.why).toMatch(/60 days old/);
  });

  it('fails a measured claim the measurement does not support', async () => {
    /*
     * The case the work order describes in words: "if p50 comes back at 38 hours, the
     * claim text changes to match the measurement". Without this the register would
     * enforce only that somebody is still measuring, while a sentence promising 24 kept
     * rendering at 38.
     */
    const measured = { ...sample, id: 'test.promise', kind: 'measured' as const,
      text: 'A nurse introduced within 24 hours.',
      binding: {
        via: 'query' as const, fn: 'p50', nullable: false as const,
        staleAfterDays: 45, mustSatisfy: '<= 24' as const,
      } };
    const ok = await resolveClaims([measured], fine({ measure: async () => ({ value: 20, ageDays: 1 }) }));
    expect(ok.failures).toEqual([]);
    const bad = await resolveClaims([measured], fine({ measure: async () => ({ value: 38, ageDays: 1 }) }));
    expect(bad.failures[0]!.why).toMatch(/measured 38 and the sentence promises <= 24/);
    expect(bad.failures[0]!.why).toMatch(/does not change to match the claim/);
  });

  it('fails a structural claim whose test does not exist', async () => {
    const structural = { ...sample, id: 'test.structural', kind: 'structural' as const,
      binding: { via: 'test' as const, testId: 'I99.nothing-asserts-this' } };
    const report = await resolveClaims([structural], fine({ testExists: async () => false }));
    expect(report.failures[0]!.why).toMatch(/no test is named I99/);
  });

  it('fails a statutory claim whose text does not quote the provision it cites', async () => {
    /*
     * Both halves look right on their own, which is why this is checked: a claim citing
     * § 1812.5095(h) over a file about something else is a quotation that has drifted
     * from what it claims to quote.
     */
    const statutory = { ...sample, id: 'test.statutory', kind: 'statutory' as const,
      binding: {
        via: 'citation' as const, statute: 'Civ. Code § 1812.5095(h)',
        textPath: 'content/statutory/h-statement.md',
      } };
    const wrong = await resolveClaims(
      [statutory], fine({ readText: async () => 'A page about something else entirely.' }));
    expect(wrong.failures[0]!.why).toMatch(/does not mention 1812\.5095/);
    const missing = await resolveClaims([statutory], fine({ readText: async () => null }));
    expect(missing.failures[0]!.why).toMatch(/missing or empty/);
  });

  it('warns rather than fails for a claim that is withheld', async () => {
    /*
     * A withheld claim's binding is still resolved — the point of registering it early
     * is to record the obligation — but an unresolvable one must not stop a deploy,
     * because the sentence is not on the page.
     */
    const withheld = { ...sample, id: 'test.withheld', withheldUntil: 'the measurement' };
    const report = await resolveClaims([withheld], fine({ countRecords: async () => 0 }));
    expect(report.failures).toEqual([]);
    expect(report.warnings.map((w) => w.id)).toEqual(['test.withheld']);
  });

  it('throws naming every failure, its sentence and its provisions', async () => {
    /*
     * One error with the whole list. A gate that reveals one failure per build is a gate
     * somebody turns off, and the provisions are in the message because the person
     * reading a build log is not always the person who registered the claim.
     */
    const two = [
      { ...sample, id: 'test.one' },
      { ...sample, id: 'test.two', exposure: ['Civ. Code § 1812.528'] },
    ];
    await expect(assertClaims(two, fine({ countRecords: async () => 0 })))
      .rejects.toThrow(/2 public claims cannot be supported/);
    const err = await assertClaims(two, fine({ countRecords: async () => 0 }))
      .then(() => new Error('it did not throw'), (e: unknown) => e as Error);
    expect(err.message).toContain('test.one');
    expect(err.message).toContain('test.two');
    expect(err.message).toContain('Civ. Code § 1812.528');
    expect(err.message).toContain(sample.text);
  });

  it('reports a withheld claim as held rather than as a failure', async () => {
    /*
     * The first run of the build gate printed `FAIL response.first-referral-24h` on a
     * build that passed, because that claim is registered and deliberately not rendering
     * until its measurement supports it. A log line saying FAIL on a successful build is
     * how people learn to read past the word.
     */
    const withheld: Claim = {
      ...sample, id: 'test.held', withheldUntil: 'the measurement supports it',
    };
    const report = await resolveClaims([withheld], fine({ countRecords: async () => 0 }));
    const line = describeResult(withheld, report.results[0]!);
    expect(line.startsWith('held')).toBe(true);
    expect(line).not.toMatch(/FAIL/);
    expect(line).toContain('Withheld until: the measurement supports it');
  });

  it('turns a thrown resolver into a failure rather than a crash', async () => {
    // A database that refuses mid-build must fail the claim, not the process, so the log
    // says which claim could not be checked.
    const report = await resolveClaims([sample], fine({
      countRecords: async () => { throw new Error('connection terminated'); },
    }));
    expect(report.failures[0]!.why).toMatch(/threw: connection terminated/);
  });
});
