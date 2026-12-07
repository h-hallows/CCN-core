/**
 * R22 — no structured data may declare this business a medical anything.
 *
 * WHY THIS IS THE LONGEST-LIVED RULE IN THE SET. The live WordPress property has no
 * structured data at all, and the review called that the one piece of luck on the
 * property: an SEO plugin in this category very commonly assigns `MedicalBusiness` or
 * `HomeHealthCareService` by default, and either is a machine-readable § 1812.533(b)(4)
 * violation — a declaration to every crawler that the entity is a medical provider,
 * emitted by a dropdown nobody remembers choosing.
 *
 * Schema gets added by plugins, by contractors, and by future sessions that have read
 * none of this. A check in a build outlives the institutional memory, which is the whole
 * argument for it: the people who know why this matters will not always be the people
 * editing the page.
 *
 * READ AS TEXT, like the rest of this lint. The JSON-LD in these applications is built
 * in TypeScript and serialised at render, so there is no JSON file to parse — and a rule
 * that only examined built output would pass on the source a reviewer is reading.
 * `CCN-external: tests/csp.test.ts` and `tests/marketing.test.ts` assert the rendered
 * shape as well, so both ends are covered.
 */

/**
 * The types that say "medical provider" to a crawler.
 *
 * Every one of these is a schema.org type a plugin might choose for a business like this
 * one. `Nurse` is in the list and is the subtlest: it is the correct type for a PERSON
 * who is a nurse, and this registry publishes no such entity — a `Nurse` node on these
 * pages would mean the registry had declared one of the people it refers to be its own.
 */
export const FORBIDDEN_SCHEMA_TYPES = [
  'MedicalBusiness', 'MedicalOrganization', 'MedicalClinic', 'Hospital', 'Physician',
  'HomeHealthCareService', 'NursingHome', 'MedicalCondition', 'MedicalProcedure',
  'MedicalTherapy', 'Nurse', 'HealthAndBeautyBusiness', 'Dentist', 'Pharmacy',
  'DiagnosticLab', 'MedicalSpecialty', 'EmergencyService', 'Patient',
];

/** The types these applications may declare, and nothing else. */
export const PERMITTED_SCHEMA_TYPES = [
  'Organization', 'LocalBusiness', 'WebSite', 'WebPage', 'BreadcrumbList',
  'ListItem', 'FAQPage', 'Question', 'Answer', 'PostalAddress', 'OpeningHoursSpecification',
  'ContactPoint', 'Service', 'OfferCatalog', 'Offer', 'ImageObject', 'Person',
];

/**
 * `"@type": "X"` and `'@type': "X"`, in either quote style, including inside an array.
 *
 * Matched on the KEY rather than on the forbidden word anywhere in the file, because
 * `MedicalBusiness` appears in this rule's own tests and in the prose explaining why it
 * is refused — and a rule that cannot tell its own explanation from a violation is one
 * that gets satisfied by deleting the explanation.
 */
const TYPE_KEY = /['"]@type['"]\s*:\s*(\[[^\]]*\]|['"][^'"]+['"])/g;

/**
 * @param {string} text the file's source
 * @returns {{ index: number, match: string, why: string }[]}
 */
export function findSchemaTypeHits(text) {
  /** @type {{ index: number, match: string, why: string }[]} */
  const hits = [];
  for (const m of text.matchAll(TYPE_KEY)) {
    const declared = [...(m[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((t) => t[1] ?? '');
    for (const type of declared) {
      if (FORBIDDEN_SCHEMA_TYPES.includes(type)) {
        hits.push({
          index: m.index ?? 0,
          match: type,
          why: `"${type}" declares this business a medical provider to every crawler `
            + 'that reads the page, which is Civil Code § 1812.533(b)(4) in a form a '
            + 'machine acts on. Permitted: '
            + `${PERMITTED_SCHEMA_TYPES.slice(0, 4).join(', ')} and the rest of `
            + 'PERMITTED_SCHEMA_TYPES.',
        });
        continue;
      }
      if (!PERMITTED_SCHEMA_TYPES.includes(type)) {
        hits.push({
          index: m.index ?? 0,
          match: type,
          why: `"${type}" is not on the permitted list. It may be harmless — add it to `
            + 'PERMITTED_SCHEMA_TYPES in CCN-core src/lint/schemaType.mjs with a reason '
            + '— but an unreviewed @type is how a medical one arrives.',
        });
      }
    }
  }
  return hits;
}
