/**
 * The migration list, checked without opening a database.
 *
 * Deliberately in its own file with no `seededDb` call. These checks exist to explain a
 * failure that otherwise surfaces as "trigger already exists" in an unrelated suite one
 * run later — and a test that needs the database cannot explain a problem that stops the
 * database being built. The first draft lived in schemaParity.test.ts and was skipped
 * along with everything else in it.
 */
import { describe, expect, it } from 'vitest';
import { migrationFiles } from '../src/db/migrate';
import { MIGRATION_NAMES } from '../src/db/migrationNames';

/**
 * The migration list is load-bearing, and its only key is the filename.
 *
 * `applyMigrations` applies every `*.sql` in `migrations/` in filename order, once each,
 * recording the name in `_migrations`. So a second file whose name differs produces a
 * second application of the same statements — and the failure is not a clash in the
 * migration you are writing, it is "trigger already exists" in an unrelated suite one
 * run later, after the half-applied transaction has left the trigger behind and the
 * record of it unwritten.
 *
 * That happened while 0028 was being written: a backup written beside the file on a
 * synced folder came back as `0028_… 2.sql`, both files ended in `.sql`, and both ran.
 * The name is the index, so the names have to be unambiguous.
 */
describe('the migration list', () => {
  const files = migrationFiles().map((m) => m.name);

  it('numbers every migration once', () => {
    const seen = new Map<string, string[]>();
    for (const name of files) {
      const prefix = name.slice(0, 4);
      seen.set(prefix, [...(seen.get(prefix) ?? []), name]);
    }
    const duplicated = [...seen.entries()].filter(([, names]) => names.length > 1);
    expect(duplicated.map(([p, names]) => `${p}: ${names.join(', ')}`)).toEqual([]);
  });

  it('names them so that filename order is numeric order', () => {
    const malformed = files.filter((n) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(n));
    expect(malformed, `not NNNN_lower_snake_case.sql: ${malformed.join(', ')}`).toEqual([]);
  });

  it('leaves no gap in the sequence', () => {
    const numbers = files.map((n) => Number(n.slice(0, 4))).sort((a, b) => a - b);
    const gaps = numbers
      .map((n, i) => (i > 0 && n !== numbers[i - 1]! + 1 ? `${numbers[i - 1]} -> ${n}` : null))
      .filter(Boolean);
    expect(gaps).toEqual([]);
  });
});

/**
 * The manifest against the directory.
 *
 * `MIGRATION_NAMES` exists because a bundler traces imports and not `readdir`, so
 * anything shipped to a serverless runtime cannot see `migrations/`. A hand-written copy
 * of a directory is a copy that drifts, and the drift is silent in the place it matters
 * — a deployed /api/health reporting a schema it cannot actually check. So the copy is
 * compared here, in the file that already knows how the list is supposed to look.
 */
describe('the migration manifest', () => {
  it('lists exactly the files on disk, in the same order', () => {
    expect(MIGRATION_NAMES).toEqual(migrationFiles().map((m) => m.name));
  });

  it('is not empty, which a bundler returning nothing would also look like', () => {
    // The failure this guards is a build where the directory read came back empty and
    // everything downstream agreed with it.
    expect(MIGRATION_NAMES.length).toBeGreaterThan(30);
  });
});
