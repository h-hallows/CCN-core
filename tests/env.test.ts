/**
 * The production database guard.
 *
 * This exists because of a real incident: the console deployed with no DATABASE_URL,
 * silently fell back to embedded PGlite on a read-only serverless filesystem, and the
 * only symptom was a 500 on /login/verify — three clicks from the cause, on the one route
 * that happened to touch the database first.
 */
import { describe, expect, it } from 'vitest';
import {
  ConfigError, describeConnection, resolveDatabaseConfig, resolveMigrationConfig,
  signInOrigin,
} from '../src/env';

const REMOTE = 'postgres://u:secret@db.example.com:5432/ccn?sslmode=require';
const POOLED = 'postgres://u:secret@db.example.com:6543/ccn?sslmode=require';

describe('resolveDatabaseConfig', () => {
  it('uses DATABASE_URL whenever one is set', () => {
    expect(resolveDatabaseConfig({ NODE_ENV: 'production', DATABASE_URL: REMOTE }))
      .toEqual({ driver: 'postgres', url: REMOTE });
  });

  it('falls back to the embedded database in development', () => {
    expect(resolveDatabaseConfig({ NODE_ENV: 'development' })).toEqual({ driver: 'pglite' });
    expect(resolveDatabaseConfig({ NODE_ENV: 'test' })).toEqual({ driver: 'pglite' });
  });

  it('refuses to fall back in production', () => {
    expect(() => resolveDatabaseConfig({ NODE_ENV: 'production' })).toThrow(ConfigError);
  });

  it('treats an empty or whitespace DATABASE_URL as unset', () => {
    expect(() => resolveDatabaseConfig({ NODE_ENV: 'production', DATABASE_URL: '   ' }))
      .toThrow(ConfigError);
    expect(resolveDatabaseConfig({ NODE_ENV: 'development', DATABASE_URL: '' }))
      .toEqual({ driver: 'pglite' });
  });

  it('names what to set, so the message is actionable from a log line alone', () => {
    try {
      resolveDatabaseConfig({ NODE_ENV: 'production' });
      throw new Error('expected a ConfigError');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('npm run db:deploy');
    }
  });

  it('offers no escape hatch — a flag to re-enable the fallback would be set once and forgotten', () => {
    expect(() => resolveDatabaseConfig({
      NODE_ENV: 'production',
      ...{ ALLOW_EMBEDDED_DB: '1', PGLITE_DIR: '/tmp/x' },
    } as never)).toThrow(ConfigError);
  });
});

describe('Vercel marketplace variables', () => {
  it('uses POSTGRES_URL when DATABASE_URL is absent', () => {
    expect(resolveDatabaseConfig({ NODE_ENV: 'production', POSTGRES_URL: POOLED }))
      .toEqual({ driver: 'postgres', url: POOLED });
  });

  it('prefers an explicit DATABASE_URL over the injected one', () => {
    expect(resolveDatabaseConfig({ DATABASE_URL: REMOTE, POSTGRES_URL: POOLED }))
      .toEqual({ driver: 'postgres', url: REMOTE });
  });

  it('finds the unpooled connection under either injected name', () => {
    expect(resolveMigrationConfig({ POSTGRES_URL: POOLED, DATABASE_URL_UNPOOLED: REMOTE }))
      .toEqual({ driver: 'postgres', url: REMOTE });
    expect(resolveMigrationConfig({ POSTGRES_URL: POOLED, POSTGRES_URL_NON_POOLING: REMOTE }))
      .toEqual({ driver: 'postgres', url: REMOTE });
  });

  it('prefers an explicit DIRECT_URL over the injected ones', () => {
    expect(resolveMigrationConfig({
      DIRECT_URL: REMOTE, DATABASE_URL_UNPOOLED: POOLED, POSTGRES_URL_NON_POOLING: POOLED,
    })).toEqual({ driver: 'postgres', url: REMOTE });
  });
});

describe('migrating through a pooler is refused', () => {
  it('rejects a transaction pooler on port 6543', () => {
    expect(() => resolveMigrationConfig({ DATABASE_URL: POOLED }))
      .toThrow(/pooled|CREATE TRIGGER/i);
  });

  it('rejects a host that announces itself as a pooler', () => {
    expect(() => resolveMigrationConfig({
      DATABASE_URL: 'postgres://u:p@aws-0-us-west-1.pooler.supabase.com:5432/postgres',
    })).toThrow(/pooled/i);
  });

  it('rejects a pgbouncer query flag', () => {
    expect(() => resolveMigrationConfig({
      DATABASE_URL: 'postgres://u:p@db.example.com:5432/ccn?pgbouncer=true',
    })).toThrow(/pooled/i);
  });

  it('allows a plain direct connection as the only URL, which is the local case', () => {
    expect(resolveMigrationConfig({ DATABASE_URL: REMOTE }))
      .toEqual({ driver: 'postgres', url: REMOTE });
  });

  it('names the host but never the password when it refuses', () => {
    try {
      resolveMigrationConfig({ DATABASE_URL: POOLED });
      throw new Error('expected a ConfigError');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('db.example.com:6543');
      expect(message).not.toContain('secret');
    }
  });
});

describe('resolveMigrationConfig', () => {
  it('prefers DIRECT_URL, because a pooler cannot run migration 0001', () => {
    expect(resolveMigrationConfig({ DATABASE_URL: POOLED, DIRECT_URL: REMOTE }))
      .toEqual({ driver: 'postgres', url: REMOTE });
  });

  it('falls back to DATABASE_URL when it is not itself a pooler', () => {
    expect(resolveMigrationConfig({ DATABASE_URL: REMOTE }))
      .toEqual({ driver: 'postgres', url: REMOTE });
  });

  it('applies the same production rule', () => {
    expect(() => resolveMigrationConfig({ NODE_ENV: 'production' })).toThrow(ConfigError);
    expect(resolveMigrationConfig({ NODE_ENV: 'development' })).toEqual({ driver: 'pglite' });
  });
});

describe('describeConnection', () => {
  it('names the host and database and never the password', () => {
    const described = describeConnection(REMOTE);
    expect(described).toBe('db.example.com:5432/ccn');
    expect(described).not.toContain('secret');
    expect(described).not.toContain('u:');
  });

  it('does not throw on a malformed connection string', () => {
    expect(describeConnection('not a url')).toBe('an unparseable connection string');
  });
});

/**
 * A sign-in link's origin comes from the deployment, never from the request.
 *
 * The defect this is about: both applications built the link from the `Host` header, so
 * one request with that header changed made this software mint a real single-use token
 * and email the rightful owner a link to somebody else's server. `signInOrigin` takes no
 * request, which is the fix — there is no parameter to get wrong — and these are the
 * rules that keep it that way.
 */
describe('the origin a sign-in link points at', () => {
  it('cannot be told what it is, because it takes no request', () => {
    /*
     * The strongest assertion in this block and the one that is not about a value: the
     * function's arity. A later "improvement" that accepts a host so the dev experience
     * is nicer reintroduces exactly the defect, and it fails here before it is written
     * into a page.
     */
    expect(signInOrigin.length).toBe(2);
  });

  it('prefers the variable each application already had', () => {
    expect(signInOrigin({ CONSOLE_URL: 'https://console.example.com' }, 'console'))
      .toBe('https://console.example.com');
    expect(signInOrigin({ PORTAL_URL: 'https://care.example.com' }, 'portal'))
      .toBe('https://care.example.com');
  });

  it('falls back to the platform URL, which the request cannot set', () => {
    expect(signInOrigin(
      { VERCEL_PROJECT_PRODUCTION_URL: 'ccn.vercel.app', NODE_ENV: 'production' },
      'console',
    )).toBe('https://ccn.vercel.app');
  });

  it('strips a trailing slash, and refuses a value with no scheme', () => {
    expect(signInOrigin({ CONSOLE_URL: 'https://c.example.com/' }, 'console'))
      .toBe('https://c.example.com');
    // `CONSOLE_URL=console.example.com` yields a relative path in an email: unclickable.
    expect(() => signInOrigin({ CONSOLE_URL: 'console.example.com' }, 'console'))
      .toThrow(/must include the scheme/);
    expect(() => signInOrigin({ PORTAL_URL: 'ftp://care.example.com' }, 'portal'))
      .toThrow(/http or https/);
  });

  it('refuses on a deployment with nothing set, and says nothing was sent', () => {
    expect(() => signInOrigin({ NODE_ENV: 'production' }, 'console'))
      .toThrow(/CONSOLE_URL/);
    expect(() => signInOrigin({ NODE_ENV: 'production' }, 'console'))
      .toThrow(/no token was issued/);
    expect(() => signInOrigin({ NODE_ENV: 'production' }, 'portal'))
      .toThrow(/PORTAL_URL and NEXT_PUBLIC_SITE_URL/);
  });

  it('keeps the local default, because a dev link has nowhere else to point', () => {
    expect(signInOrigin({}, 'console')).toBe('http://localhost:3000');
    expect(signInOrigin({}, 'portal')).toBe('http://localhost:3003');
  });

  it('treats a blank variable as unset, not as a value', () => {
    // A Vercel field saved empty, or a `CONSOLE_URL=` line. `??` would pass it through.
    expect(signInOrigin({ CONSOLE_URL: '   ', VERCEL_PROJECT_PRODUCTION_URL: 'x.app' }, 'console'))
      .toBe('https://x.app');
  });
});
