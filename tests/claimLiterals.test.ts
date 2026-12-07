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
      + '<p>We inspect every licence ourselves before anybody is referred.</p>';
    expect(hits(source)).toEqual([]);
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
    expect(found).toHaveLength(1);
    expect(found[0]!.why).toMatch(/no claim is registered as "response\.within-the-hour"/);
  });

  it('accepts a page that renders a Claim component', () => {
    expect(hits('<Claim id="model.direct-contracting" />')).toEqual([]);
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
