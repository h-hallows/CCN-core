/**
 * Resolve every claim's binding, and refuse the build if one does not resolve.
 *
 * WHY THE RESOLVERS ARE INJECTED. This module takes a database handle, a measurement
 * registry and a file reader as arguments rather than importing them. Three reasons, and
 * the third is the one that matters: a pure function over its inputs is testable without
 * a deployment; core must not decide which database an application talks to; and the
 * same function then runs in three places that have different things available — a
 * test with PGlite, a production build with the pooled connection, and a script with the
 * owner's string.
 *
 * WHAT A FAILURE PRINTS. The claim id, the sentence, and the exposure provisions. A
 * build log that says "claim failed" is a build log somebody ignores; one that says
 * `response.first-referral-24h — Civ. Code § 1812.533(b)(1) — p50FirstReferralHours
 * returned null` is one they act on, and the provisions are there because the person
 * reading the log at 2am is not necessarily the person who registered the claim.
 */
import type {
  Claim, ClaimReport, ClaimResult,
} from './types';

export interface ClaimResolvers {
  /** Count rows matching a predicate on a table. `null` when the table is unreachable. */
  countRecords(table: string, predicate: string): Promise<number | null>;
  /**
   * The named measurement, plus how old its newest datum is in days.
   *
   * Two values rather than one because a measured claim fails in two different ways —
   * no data, and data nobody has refreshed — and a build log that cannot tell them apart
   * sends somebody to look at the wrong thing.
   */
  measure(fn: string): Promise<{ value: number | null; ageDays: number | null }>;
  /** Whether a test with this id exists in the suite. */
  testExists(testId: string): Promise<boolean>;
  /** The text at this path, or null when there is none. */
  readText(path: string): Promise<string | null>;
}

const COMPARISONS: Record<string, (a: number, b: number) => boolean> = {
  '<=': (a, b) => a <= b,
  '>=': (a, b) => a >= b,
  '<': (a, b) => a < b,
  '>': (a, b) => a > b,
};

async function resolveOne(claim: Claim, r: ClaimResolvers): Promise<ClaimResult> {
  const withheld = Boolean(claim.withheldUntil);
  const base = { id: claim.id, withheld };
  const b = claim.binding;

  if (b.via === 'records') {
    const n = await r.countRecords(b.table, b.predicate);
    if (n === null) {
      return { ...base, ok: false, why: `could not read ${b.table}` };
    }
    if (b.minRows !== undefined && n < b.minRows) {
      return {
        ...base, ok: false, value: n,
        why: `${b.table} has ${n} row${n === 1 ? '' : 's'} matching \`${b.predicate}\`, `
          + `and this claim needs ${b.minRows}. The practice behind the sentence has `
          + 'lapsed, or it was never recorded.',
      };
    }
    if (b.maxRows !== undefined && n > b.maxRows) {
      /*
       * A universal with a counterexample. The predicate selected the rows that make the
       * sentence false, and some exist — so the message names them as such rather than
       * talking about a count, because the person reading the build log needs to know
       * that the claim is now untrue and not merely unsupported.
       */
      return {
        ...base, ok: false, value: n,
        why: `${n} row${n === 1 ? '' : 's'} in ${b.table} contradict this claim `
          + `(\`${b.predicate}\`), and a universal admits none. The sentence is not `
          + 'unsupported — it is false until those rows are put right.',
      };
    }
    if (b.minRows === undefined && b.maxRows === undefined) {
      return {
        ...base, ok: false, value: n,
        why: `${b.table} binding sets neither minRows nor maxRows, so it asserts nothing`,
      };
    }
    return { ...base, ok: true, value: n };
  }

  if (b.via === 'query') {
    const { value, ageDays } = await r.measure(b.fn);
    if (value === null) {
      return {
        ...base, ok: false, value: null,
        why: `${b.fn} returned null. A measurement with too few data points behind it is `
          + 'not support for a public promise, and null here is the designed answer '
          + 'rather than a fault.',
      };
    }
    if (ageDays !== null && ageDays > b.staleAfterDays) {
      return {
        ...base, ok: false, value,
        why: `${b.fn}'s newest datum is ${Math.round(ageDays)} days old and this claim `
          + `goes stale after ${b.staleAfterDays}. A figure from March is not a true `
          + 'claim in December.',
      };
    }
    if (b.mustSatisfy) {
      const [op, limitText] = b.mustSatisfy.split(' ');
      const limit = Number(limitText);
      const compare = COMPARISONS[op ?? ''];
      if (!compare) return { ...base, ok: false, value, why: `unreadable comparison "${b.mustSatisfy}"` };
      if (!compare(value, limit)) {
        return {
          ...base, ok: false, value,
          why: `${b.fn} measured ${value} and the sentence promises ${b.mustSatisfy}. `
            + 'The claim text has to change to match the measurement; the measurement '
            + 'does not change to match the claim.',
        };
      }
    }
    return { ...base, ok: true, value };
  }

  if (b.via === 'test') {
    const exists = await r.testExists(b.testId);
    return exists
      ? { ...base, ok: true }
      : {
        ...base, ok: false,
        why: `no test is named ${b.testId}. A structural claim is true by construction, `
          + 'and the test is the construction — without it the sentence is an assertion '
          + 'about the system made by the same people who could change it.',
      };
  }

  const text = await r.readText(b.textPath);
  if (!text || !text.trim()) {
    return { ...base, ok: false, why: `${b.textPath} is missing or empty` };
  }
  /*
   * The provision has to appear in the text it cites. A citation naming
   * § 1812.5095(h) over a file that does not mention it is how a quotation drifts from
   * what it claims to quote — and the drift is invisible, because both halves look
   * right on their own.
   */
  const needle = b.statute.replace(/\s+/g, ' ').trim();
  const sectionNumber = /(\d+\.\d+(?:\.\d+)?)(\([a-z0-9]+\))*/i.exec(needle)?.[0];
  if (sectionNumber && !text.includes(sectionNumber)) {
    return {
      ...base, ok: false,
      why: `${b.textPath} does not mention ${sectionNumber}, which this claim cites`,
    };
  }
  return { ...base, ok: true };
}

/**
 * Resolve every claim. Does not throw — the caller decides what a failure means, because
 * a production build and a local `npm run claims` want different things from the same
 * answer.
 */
export async function resolveClaims(
  claims: readonly Claim[],
  resolvers: ClaimResolvers,
): Promise<ClaimReport> {
  const results: ClaimResult[] = [];
  for (const claim of claims) {
    try {
      results.push(await resolveOne(claim, resolvers));
    } catch (err) {
      results.push({
        id: claim.id, ok: false, withheld: Boolean(claim.withheldUntil),
        why: `resolving the binding threw: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  return {
    results,
    failures: results.filter((r) => !r.ok && !r.withheld),
    warnings: results.filter((r) => (!r.ok && r.withheld) || (r.ok && r.withheld)),
  };
}

/**
 * One claim's line in a report, with the provisions it is exposed under.
 *
 * A WITHHELD CLAIM SAYS `held`, NOT `FAIL`. The first run of the build gate printed
 * `FAIL response.first-referral-24h` on a build that passed — because that claim is
 * registered and deliberately not rendering until its measurement supports it. A log
 * line saying FAIL on a successful build is how people learn to read past the word, and
 * then the real one goes unnoticed.
 */
export function describeResult(claim: Claim, result: ClaimResult): string {
  const label = result.ok ? 'ok  ' : (result.withheld ? 'held' : 'FAIL');
  const head = `${label} ${claim.id}`;
  const exposure = claim.exposure.join(', ');
  if (result.ok) return `${head}${result.value === undefined ? '' : ` = ${result.value}`}`;
  const why = result.withheld
    ? `${result.why}\n      Withheld until: ${claim.withheldUntil}`
    : result.why;
  return `${head}\n      ${exposure}\n      "${claim.text}"\n      ${why}`;
}

/**
 * The build gate. Throws with every failure named, or returns the report.
 *
 * A single error listing all of them, not the first: somebody fixing claims wants the
 * whole list, and a gate that reveals one failure per build is a gate that gets turned
 * off.
 */
export async function assertClaims(
  claims: readonly Claim[],
  resolvers: ClaimResolvers,
): Promise<ClaimReport> {
  const report = await resolveClaims(claims, resolvers);
  if (report.failures.length > 0) {
    const byId = new Map(claims.map((c) => [c.id, c] as const));
    const lines = report.failures
      .map((f) => describeResult(byId.get(f.id)!, f))
      .join('\n');
    throw new Error(
      `${report.failures.length} public claim${report.failures.length === 1 ? '' : 's'} `
      + `cannot be supported, so this build must not ship:\n${lines}\n`,
    );
  }
  return report;
}
