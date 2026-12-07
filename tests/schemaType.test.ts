/**
 * R22 — no structured data declares this business a medical anything.
 *
 * THE LONGEST-LIVED RULE IN THE SET, and the reason is not the statute but the people.
 * The live WordPress property has no structured data at all, which the review called the
 * one piece of luck on the property: an SEO plugin in this category very commonly
 * assigns `MedicalBusiness` or `HomeHealthCareService` by default, and either is a
 * machine-readable § 1812.533(b)(4) violation emitted by a dropdown nobody remembers
 * choosing.
 *
 * Schema gets added by plugins, by contractors, and by future sessions that have read
 * none of this. A check in a build outlives the institutional memory.
 *
 * ON THE GATE LIST: this file has to contain the forbidden type names in order to assert
 * they are refused, which is the same category as `tests/invariants.test.ts`.
 * See INVARIANTS.md I9.
 */
import { describe, expect, it } from 'vitest';
import {
  findSchemaTypeHits, FORBIDDEN_SCHEMA_TYPES, PERMITTED_SCHEMA_TYPES,
} from '../src/lint/schemaType.mjs';

describe('what it refuses', () => {
  it('refuses every type on the forbidden list', () => {
    for (const type of FORBIDDEN_SCHEMA_TYPES) {
      const hits = findSchemaTypeHits(`const ld = { '@type': '${type}', name: 'x' };`);
      expect(hits.map((h) => h.match), type).toContain(type);
    }
  });

  it('cites the provision, because a machine-readable violation is still one', () => {
    const [hit] = findSchemaTypeHits(`{ "@type": "MedicalBusiness" }`);
    expect(hit!.why).toMatch(/1812\.533\(b\)\(4\)/);
    expect(hit!.why).toMatch(/every crawler/);
  });

  it('refuses one hidden inside an array of types', () => {
    // The shape a plugin writes when it is "also" something: `["LocalBusiness",
    // "MedicalBusiness"]`, where the first type is the alibi.
    const hits = findSchemaTypeHits(`{ "@type": ["LocalBusiness", "MedicalBusiness"] }`);
    expect(hits.map((h) => h.match)).toEqual(['MedicalBusiness']);
  });

  it('refuses an unreviewed type that is on neither list', () => {
    /*
     * Not because `Restaurant` is harmful, but because an unreviewed `@type` is how a
     * medical one arrives: somebody adds a node, nobody reads the list, and the next
     * addition is `HomeHealthCareService`.
     */
    const [hit] = findSchemaTypeHits(`{ "@type": "Restaurant" }`);
    expect(hit!.why).toMatch(/not on the permitted list/);
    expect(hit!.why).toMatch(/an unreviewed @type is how a medical one arrives/);
  });

  it('refuses Nurse, which is the subtlest one', () => {
    /*
     * `Nurse` is the correct schema.org type for a PERSON who is a nurse, and this
     * registry publishes no such entity. A `Nurse` node on these pages would mean the
     * registry had declared one of the people it refers to be its own.
     */
    expect(findSchemaTypeHits(`{ "@type": "Nurse", name: 'Anthony' }`)).toHaveLength(1);
  });
});

describe('what it permits', () => {
  it('permits every type on the permitted list', () => {
    for (const type of PERMITTED_SCHEMA_TYPES) {
      expect(findSchemaTypeHits(`{ "@type": "${type}" }`), type).toEqual([]);
    }
  });

  it('permits the two this platform actually emits, together', () => {
    expect(findSchemaTypeHits(`{ "@type": ["Organization", "LocalBusiness"] }`))
      .toEqual([]);
  });

  it('reads the key, not the word, so prose about the rule survives', () => {
    /*
     * The failure every source-scanning rule in this repository has had at least once: a
     * rule that cannot tell its own explanation from a violation gets satisfied by
     * deleting the explanation. This sentence mentions MedicalBusiness and is not a
     * violation.
     */
    expect(findSchemaTypeHits(
      '// A plugin would have written MedicalBusiness here, which R22 refuses.',
    )).toEqual([]);
    expect(findSchemaTypeHits("const note = 'MedicalBusiness is forbidden';")).toEqual([]);
  });

  it('keeps the two lists disjoint', () => {
    const both = PERMITTED_SCHEMA_TYPES.filter((t) => FORBIDDEN_SCHEMA_TYPES.includes(t));
    expect(both, 'a type is both permitted and forbidden').toEqual([]);
  });
});
