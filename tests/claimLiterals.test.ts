/**
 * R21 — a sentence that asserts something about the service comes from the register.
 *
 * WHY A HEURISTIC, in a file of exact-string rules. Every other rule in the lint refuses
 * a known string: "fully insured" is always wrong. This one refuses a CATEGORY — an
 * assertion nothing binds — and no list can enumerate those, because the next one has
 * not been written yet.
 *
 * So the tests here are about the TRADE rather than about coverage: what it catches,
 * what it deliberately lets through, and the two ways a writer clears a line. A rule
 * that fires on "We are open on Saturdays" gets switched off, and then it catches
 * nothing at all.
 *
 * ON THE GATE LIST. This file quotes the live site's "fully insured" and "the best
 * rates" in order to assert that R21 recognises them, so it is in
 * `IDENTIFIER_GATE_FILES` beside `tests/invariants.test.ts` — the same category as any
 * rule written down: it has to contain the thing it refuses. See INVARIANTS.md I9.
 *
 * It has already earned itself. Pointed at the public platform it found 141 sentences,
 * and one of them was "we aim to call back within the hour and put names forward the
 * same day" — a published response-time promise with nothing measuring it, which is the
 * exact defect work order 04 exists to prevent. Pointed at this package it found twenty
 * test NAMES, which is how the scope came to be `app/`, `components/` and `content/`.
 */
import { describe, expect, it } from 'vitest';
import { CLAIM_MIN_LENGTH, findClaimLiteralHits } from '../src/lint/claimLiterals.mjs';
import { CLAIMS } from '../src/claims/registry.mjs';

const register = { claims: CLAIMS };
const hits = (text: string) => findClaimLiteralHits(text, register);

describe('what it catches', () => {
  it('catches an unmeasured promise in JSX text', () => {
    const found = hits('<p>We aim to call back within the hour and put names forward '
      + 'the same day.</p>');
    expect(found).toHaveLength(1);
    expect(found[0]!.why).toMatch(/no registered claim carries it/);
  });

  it('catches a universal', () => {
    expect(hits('<p>Every provider we refer has been checked by us personally.</p>'))
      .toHaveLength(1);
  });

  it('catches it in a string literal as well as in JSX text', () => {
    expect(hits("const blurb = 'We guarantee a replacement within forty-eight hours.';"))
      .toHaveLength(1);
  });

  it('names the line it is on', () => {
    const found = hits('<p>short</p>\n<p>fine</p>\n'
      + '<p>We always answer the telephone ourselves, at any hour of the night.</p>');
    expect(found[0]!.line).toBe(3);
  });
});

describe('what it lets through, on purpose', () => {
  it('ignores anything short enough to be a label', () => {
    expect(hits('<p>We are open Saturdays.</p>')).toEqual([]);
    expect('We are open Saturdays.'.length).toBeLessThan(CLAIM_MIN_LENGTH);
  });

  it('ignores prose that asserts nothing about the service', () => {
    expect(hits('<p>Century City is served by three hospitals and a great many '
      + 'discharge coordinators who know the area.</p>')).toEqual([]);
  });

  it('ignores a comment, including one that explains this rule', () => {
    /*
     * The failure that made this non-negotiable: a source scan that reads prose punishes
     * the explanation, and the explanation is where the reasoning lives in this codebase.
     */
    expect(hits('// We ensure every family is matched perfectly — this is what R21 '
      + 'refuses\nconst x = 1;')).toEqual([]);
    expect(hits('/*\n * We guarantee every referral within the hour, which nothing '
      + 'measures.\n */\nconst y = 2;')).toEqual([]);
  });

  it('ignores the register\'s own words, wherever they are rendered from', () => {
    /*
     * A page that renders a registered sentence is the GOAL, and a rule that flagged it
     * would make the register unusable. Matched on the sentence rather than on the
     * component, so a claim rendered through a wrapper, a metadata field or a template
     * is clear too.
     */
    const registered = CLAIMS.find((c) => c.id === 'model.no-direction')!;
    expect(hits(`<p>${registered.text}</p>`)).toEqual([]);
  });
});

describe('how a writer clears a line', () => {
  it('accepts a pragma naming a registered claim', () => {
    const source = '{/* claim:screening.board-verified */}\n'
      + '<p>We look at each licence ourselves before anybody is referred.</p>';
    expect(hits(source)).toEqual([]);
  });

  it('does not let a pragma clear a PROMISE', () => {
    /*
     * The one thing no escape may do, and the first version of this rule did it: the
     * pragma check returned before the scan, so a file with one pragma had its
     * measurable promises cleared along with its prose. An interval or a warranty is
     * what § 1812.533(b)(1) attaches to, and "I named a claim elsewhere in this file" is
     * not an answer to it.
     */
    const source = '{/* claim:screening.board-verified */}\n'
      + '<p>We call you back, usually within the hour if somebody is discharging.</p>';
    const found = hits(source);
    expect(found).toHaveLength(1);
    expect(found[0]!.kind).toBe('promise');
  });

  it('refuses a pragma naming a claim that does not exist', () => {
    /*
     * The failure mode a suppression comment always has: it reads as cleared and clears
     * nothing. There is no bare disable in this rule for the same reason — the point is
     * that somebody decided what makes the sentence true.
     */
    const source = '{/* claim:response.within-the-hour */}\n'
      + '<p>We aim to call back within the hour, every time.</p>';
    const found = hits(source);
    /*
     * TWO findings, and that is right: the pragma names nothing, and the sentence under
     * it is a promise that no pragma could have cleared anyway. An earlier version of
     * this test expected one, which was the version where a pragma cleared promises too.
     */
    expect(found).toHaveLength(2);
    expect(found.map((f) => f.why).join('\n'))
      .toMatch(/no claim is registered as "response\.within-the-hour"/);
    expect(found.filter((f) => f.kind === 'promise').length).toBeGreaterThanOrEqual(1);
  });

  it('accepts a page that renders a Claim component', () => {
    expect(hits('<Claim id="model.direct-contracting" />')).toEqual([]);
  });
});

describe('what measuring it against three repositories changed', () => {
  it('lets an error message through', () => {
    /*
     * About half the first run's hits on the public platform were operational microcopy:
     * "We could not take that just now. Please call us instead." Registering an error
     * message as a claim is absurd, and flagging it is the "fighting the writer" failure
     * that gets a heuristic deleted.
     */
    expect(hits('<p>We could not take that just now. Please call us instead — it is '
      + 'quicker anyway.</p>')).toEqual([]);
    expect(hits('<p>Temporarily unavailable. Please call us and we will send it to '
      + 'you.</p>')).toEqual([]);
  });

  it('lets a class list through', () => {
    // `break-all` matched the universal `all` on a word boundary. Two of eighteen hits
    // on the console were Tailwind strings.
    expect(hits('<span className="mt-0.5 break-all font-mono text-[0.625rem]">x</span>'))
      .toEqual([]);
  });

  it('lets a form\'s example answer through', () => {
    // A model answer showing a family what detail helps is an assertion about somebody's
    // mother, not about the service.
    expect(hits('<textarea placeholder="If she is unsettled at 3am it is almost always '
      + 'her hip, not confusion." />')).toEqual([]);
  });

  it('calls an interval a promise and a reply a practice', () => {
    /*
     * The split that makes two severities possible. An interval or a warranty is what
     * § 1812.533(b)(1) attaches to and is always an error; "we will call you back" is
     * what every contact form says and is ratcheted.
     */
    const promise = hits('<p>Tell us what is needed and we will call you back, usually '
      + 'within the hour if somebody is discharging today.</p>');
    expect(promise).toHaveLength(1);
    expect(promise[0]!.kind).toBe('promise');
    expect(promise[0]!.why).toMatch(/1812\.533\(b\)\(1\)/);

    const practice = hits('<p>Tell us what is needed and we will call you back about '
      + 'the days you need covered.</p>');
    expect(practice).toHaveLength(1);
    expect(practice[0]!.kind).toBe('practice');
  });

  it('does not call an ordinary intensifier a promise', () => {
    /*
     * The first version of the promise list carried a bare `all|every|always|never`, and
     * against the ten curated area pages it flagged "a downstairs room that was never
     * meant to be a bedroom" and "which is almost always the thing". Those are English,
     * not advertising.
     */
    const found = hits('<p>The hard part is that the person ends up in a downstairs room '
      + 'that was never meant to be a bedroom, and we hear it every week.</p>');
    expect(found.every((h) => h.kind === 'practice')).toBe(true);
  });

  it('calls the live site\'s four worst claims promises', () => {
    for (const sentence of [
      'Our screening process is designed to ensure total safety, compliance, and '
        + 'clinical competence for every placement we make.',
      'All of the caregivers we refer are fully insured and bonded for your protection.',
      'We work on your behalf, securing the best rates available anywhere in the city.',
    ]) {
      const found = hits(`<p>${sentence}</p>`);
      expect(found.length, sentence).toBeGreaterThan(0);
      expect(found[0]!.kind, sentence).toBe('promise');
    }
  });
});

describe('the register itself passes the rule', () => {
  it('flags nothing in its own sentences', () => {
    /*
     * Not circular — it is the one thing that must be true for the rule to be usable at
     * all. Every registered sentence is by definition a claim; the rule must recognise
     * it as registered rather than as drift, or the register is the first thing that
     * fails the build.
     */
    for (const claim of CLAIMS) {
      expect(hits(`<p>${claim.text}</p>`), claim.id).toEqual([]);
    }
  });
});
