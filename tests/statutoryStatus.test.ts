/**
 * The status map, and the one question it exists to answer.
 *
 * A delivery record is a statement that a named person handed a named document to a
 * household on a date. `complaint_contacts_sent_on` is read by the public platform to
 * tell that household whether they have it — and the § 1812.533(b)(4) complaint contacts
 * are an empty string, because nobody has supplied the two addresses. So a record saying
 * the document was delivered is false however it was sent, and the console had no way to
 * know that: the statuses live in CCN-external and the record is written by CCN-Registry.
 *
 * These tests pin the distinction the map is used for, because it is a narrow one and
 * widening it by accident would stop referrals: `unfilled` blocks a delivery record,
 * `draft` does not.
 */
import { describe, expect, it } from 'vitest';
import {
  hasTextToDeliver, STATUTORY_STATUS, STATUTORY_VERSIONS,
} from '../src/domain/statutoryVersions';

describe('the statutory status map', () => {
  it('covers exactly the documents the version map covers', () => {
    // Two maps keyed on the same documents, so a document added to one and not the
    // other would leave `hasTextToDeliver` answering undefined !== 'unfilled' — true,
    // which is the wrong way for this to fail.
    expect(Object.keys(STATUTORY_STATUS).sort()).toEqual(Object.keys(STATUTORY_VERSIONS).sort());
  });

  it('every entry is one of the four statuses', () => {
    for (const [key, status] of Object.entries(STATUTORY_STATUS)) {
      expect(['statute', 'approved', 'draft', 'unfilled'], key).toContain(status);
    }
  });

  it('refuses a delivery record only where there is no text', () => {
    expect(hasTextToDeliver('complaints')).toBe(false);
    for (const key of ['oral', 'written', 'nurses_registry', 'provider_notice'] as const) {
      expect(hasTextToDeliver(key), `${key} has text and must stay recordable`).toBe(true);
    }
  });

  it('a draft stays recordable, which is the point of the narrow reading', () => {
    /*
     * The assertion that stops this map from quietly becoming a referral block. Both
     * § 1812.533(b)(4) and § 1812.5095(d) texts are counsel drafts; if `draft` were
     * treated as undeliverable here, every nursing referral in the product would stop,
     * and it would stop because of a judgment the software is not entitled to make.
     * Whether to hand a household an unapproved draft is for the operator and counsel.
     */
    expect(STATUTORY_STATUS.nurses_registry).toBe('draft');
    expect(hasTextToDeliver('nurses_registry')).toBe(true);
    expect(STATUTORY_STATUS.provider_notice).toBe('draft');
    expect(hasTextToDeliver('provider_notice')).toBe(true);
  });

  it('the complaint contacts are the one blocked document, and deliberately', () => {
    const blocked = Object.keys(STATUTORY_STATUS)
      .filter((k) => !hasTextToDeliver(k as keyof typeof STATUTORY_STATUS));
    expect(blocked, 'a second blocked document is a change in what the product refuses,'
      + ' not a status edit — it stops an operator recording something they may well'
      + ' have done, so it belongs in a commit that says so').toEqual(['complaints']);
  });
});
