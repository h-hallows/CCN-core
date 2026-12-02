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
