/**
 * No committed file in this repository hands out a database role's password.
 *
 * WHAT THIS IS ABOUT. `scripts/sql/app-role.sql` used to live here, and its line 13 was
 *
 *   CREATE ROLE ccn_app LOGIN PASSWORD 'REPLACE_ME';
 *
 * under a comment saying "Replace the password before running". This package is public —
 * both applications install it over unauthenticated https from a git tag — and the
 * obvious reading of its own header ("Run this ONCE, after npm run db:deploy") leaves a
 * role with `LOGIN`, a published password and `SELECT, INSERT, UPDATE ON ALL TABLES` on a
 * database reachable from the internet. The file was also two migrations out of date:
 * 0003 creates `ccn_app` NOLOGIN, and the script's `GRANT … ON ALL TABLES` would have
 * undone 0034's revoke of table-wide SELECT on `cases`, which is what keeps a door code
 * behind `household_profile_for()`. (Its `ALTER DEFAULT PRIVILEGES` would not — that
 * reaches future tables only. The `ALL TABLES` line is the one that bites.)
 *
 * It is deleted rather than corrected: migrations own the roles now, and CCN-Registry
 * keeps the one runbook that is still true. The rule below is what stops the next one.
 *
 * WHY A RULE AND NOT A DELETION. The deletion fixes the instance. A placeholder
 * credential in a file somebody is told to edit before running is a shape, and it comes
 * back as `'changeme'`, `'postgres'` or a real password pasted in by accident — which is
 * worse, since it would then be in the history. So the assertion is over the whole tree.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SKIP = new Set(['node_modules', '.git', 'dist', '.pglite', 'coverage']);

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files(full, out);
    else out.push(full);
  }
  return out;
}

/** This file quotes the defect it is about, so it cannot be its own counter-example. */
const SELF = join(ROOT, 'tests', 'roleCredentials.test.ts');

describe('role credentials are not in the repository', () => {
  const corpus = files(ROOT).filter((f) => f !== SELF
    && /\.(sql|ts|tsx|mjs|js|md|ya?ml|json|sh)$/.test(f));

  it('scanned something, so an empty corpus cannot pass', () => {
    expect(corpus.length).toBeGreaterThan(80);
  });

  it('no CREATE or ALTER ROLE anywhere carries a PASSWORD', () => {
    const offenders: string[] = [];
    for (const file of corpus) {
      const text = readFileSync(file, 'utf8');
      // One statement at a time: `[^;]*` stops at the statement end, so an unrelated
      // PASSWORD later in the file is not attributed to this one.
      for (const m of text.matchAll(/(?:CREATE|ALTER)\s+(?:ROLE|USER)\b[^;]{0,400}?\bPASSWORD\b/gi)) {
        offenders.push(`${file.slice(ROOT.length + 1)}: ${m[0].replace(/\s+/g, ' ').slice(0, 80)}`);
      }
    }
    expect(offenders, 'a password for a database role belongs in the deployment '
      + 'environment. CCN-Registry: scripts/mint-console-password.mjs sets one and writes '
      + 'it to a file outside any repository; migration 0045 says why it cannot be here.')
      .toEqual([]);
  });

  it('no script outside migrations/ creates or grants to a role', () => {
    /*
     * The second half of the same lesson. A runbook that grants privileges drifts from
     * the migrations silently, because nothing applies it twice and nothing checks it —
     * which is how the deleted file came to contradict 0003 and 0034 at once.
     */
    const offenders: string[] = [];
    for (const file of corpus) {
      const rel = file.slice(ROOT.length + 1);
      if (rel.startsWith('migrations/') || rel.startsWith('tests/')) continue;
      if (!/\.sql$/.test(rel)) continue;
      const text = readFileSync(file, 'utf8')
        .replace(/--[^\n]*/g, '')          // line comments
        .replace(/\/\*[\s\S]*?\*\//g, ''); // block comments
      if (/(?:CREATE|ALTER|DROP)\s+ROLE\b|\bGRANT\b|\bALTER\s+DEFAULT\s+PRIVILEGES\b/i.test(text)) {
        offenders.push(rel);
      }
    }
    expect(offenders, 'privileges belong in a migration, so that an environment somebody '
      + 'ran a script against and one that applied the migrations are the same environment')
      .toEqual([]);
  });
});
