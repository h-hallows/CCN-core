/**
 * The posture, asserted so that changing it is a deliberate act.
 *
 * The thing worth testing here is not that a function returns a list. It is that the
 * list is the superset for a Chapter 7 referral and the Chapter 2 pair otherwise, and
 * that the alternative counsel may choose is declared rather than imagined — so an
 * answer to COUNSEL.md 20 is one edit with one failing test to update, instead of a
 * search across two applications for where the habit lives.
 */
import { describe, expect, it } from 'vitest';
import {
  CHAPTER_2_ONLY, CHAPTER_7_ONLY, SUPERSET, disclosuresFor, STATUTORY_VERSIONS,
} from '../src/domain/index';

describe('which statutory documents a referral delivers', () => {
  it('gives a Chapter 7 referral all four', () => {
    const posture = disclosuresFor(true);
    expect(posture.posture).toBe('superset');
    expect([...posture.deliver])
      .toEqual(['oral', 'written', 'nurses_registry', 'complaints']);
  });

  it('gives every other referral the § 1812.5095(f) pair and nothing else', () => {
    const posture = disclosuresFor(false);
    expect(posture.posture).toBe('chapter_2_only');
    expect([...posture.deliver]).toEqual(['oral', 'written']);
    // The residence disclosure is a nurses' registry obligation. A companion case has
    // no nurse in it, and delivering it anyway would be telling a family that licensed
    // nursing personnel are involved when none are.
    expect(posture.deliver).not.toContain('nurses_registry');
  });

  it('declares the narrower posture counsel may choose, rather than describing it', () => {
    /*
     * § 1812.524(b) reads as Chapter 7 governing alone for a private duty nursing
     * referral. If counsel agrees, `disclosuresFor(true)` returns CHAPTER_7_ONLY and
     * this is what stops being delivered — two documents, named, reviewable now.
     */
    expect([...CHAPTER_7_ONLY.deliver]).toEqual(['nurses_registry', 'complaints']);
    const dropped = SUPERSET.deliver.filter((k) => !CHAPTER_7_ONLY.deliver.includes(k));
    expect([...dropped]).toEqual(['oral', 'written']);
  });

  it('names only documents that have a version in core, so none can be a typo', () => {
    for (const posture of [SUPERSET, CHAPTER_7_ONLY, CHAPTER_2_ONLY]) {
      for (const key of posture.deliver) {
        expect(STATUTORY_VERSIONS[key], `${key} has no version`).toBeTruthy();
      }
    }
  });

  it('is the only place the superset is stated', () => {
    /*
     * The failure this is about: the posture was enacted in two applications and
     * declared in neither, so counsel's answer had nowhere to land. A second list of
     * the four keys somewhere else recreates that, whatever it is called.
     */
    expect(SUPERSET.deliver.length).toBe(4);
    expect(new Set(SUPERSET.deliver).size).toBe(4);
  });
});
