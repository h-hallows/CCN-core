/**
 * The database connection is encrypted unless it is to this machine.
 *
 * WHY THIS FILE EXISTS. The decision used to be read off the connection string —
 * `sslmode=require` present meant verify, absent meant `ssl: undefined`, which `pg`
 * resolves to `defaults.ssl === false`. So the string the Supabase dashboard hands you,
 * which has no `sslmode`, produced a cleartext connection carrying household health
 * records and session token hashes, and nothing anywhere said so: `.env.example` asks for
 * the parameter and `resolveDatabaseConfig` accepts any non-empty string.
 *
 * The rule is therefore about the HOST, not about what the string requested, because a
 * deployer can forget a query parameter and cannot forget which machine they are talking
 * to.
 */
import { describe, expect, it } from 'vitest';
import { sslFor } from '../src/db/client';

describe('TLS is decided by where the database is', () => {
  it('verifies for every remote host, with or without sslmode', () => {
    for (const url of [
      'postgres://u:p@aws-2-us-east-1.pooler.supabase.com:6543/postgres',
      'postgres://u:p@aws-2-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require',
      'postgres://u:p@db.example.supabase.co:5432/postgres',
      'postgresql://u:p@10.0.0.9:5432/ccn',
      'postgres://u:p@ccn-db.internal:5432/ccn?sslmode=disable',
    ]) {
      expect(sslFor(url), `${url} must be encrypted`).toEqual({ rejectUnauthorized: true });
    }
  });

  it('leaves a local development database alone', () => {
    for (const url of [
      'postgres://ccn:ccn@localhost:5433/ccn_registry',
      'postgres://ccn:ccn@127.0.0.1:5432/ccn',
      'postgres://ccn:ccn@[::1]:5432/ccn',
      'postgres://ccn:ccn@db.localhost:5432/ccn',
    ]) {
      expect(sslFor(url), `${url} has no certificate to verify`).toBeUndefined();
    }
  });

  it('fails towards encryption on a string it cannot parse', () => {
    // A host it cannot read is not a reason to send the data in the clear. The failure
    // mode of requiring TLS where it is not wanted is a connection error somebody sees.
    expect(sslFor('not a url')).toEqual({ rejectUnauthorized: true });
    expect(sslFor('')).toEqual({ rejectUnauthorized: true });
  });

  it('does not accept `sslmode=disable` as permission', () => {
    // The old implementation's shape invited this reading: that the connection string is
    // the authority. It is not — the string is written by whoever is deploying, and the
    // data belongs to households who are not in that conversation.
    expect(sslFor('postgres://u:p@prod.example.com:5432/d?sslmode=disable'))
      .toEqual({ rejectUnauthorized: true });
  });
});
