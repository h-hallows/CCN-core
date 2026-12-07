/**
 * Environment guards.
 *
 * The embedded PGlite database is right for local development and wrong everywhere else.
 * On a serverless host the filesystem is read-only outside /tmp, and even where it is
 * writable every invocation gets its own container — so each request would get its own
 * empty database, sessions would never survive, and the symptom would be an unexplained
 * 500 several clicks away from the cause.
 *
 * Falling back silently is the failure mode worth preventing, so a production build with
 * no DATABASE_URL refuses to connect at all and says exactly what to set.
 */

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface EnvLike {
  NODE_ENV?: string | undefined;
  DATABASE_URL?: string | undefined;
  DIRECT_URL?: string | undefined;
  // Injected automatically when the database is provisioned through the Vercel
  // marketplace. Reading them means a correct deployment needs nothing set by hand,
  // and nobody has to know which of these is the pooled one.
  POSTGRES_URL?: string | undefined;
  DATABASE_URL_UNPOOLED?: string | undefined;
  POSTGRES_URL_NON_POOLING?: string | undefined;
}

/** In order of preference. The first non-empty one wins. */
const POOLED_KEYS = ['DATABASE_URL', 'POSTGRES_URL'] as const;
const DIRECT_KEYS = [
  'DIRECT_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING',
] as const;

function firstSet(env: EnvLike, keys: readonly (keyof EnvLike)[]): string | undefined {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return undefined;
}

export type DatabaseConfig =
  | { driver: 'postgres'; url: string }
  | { driver: 'pglite' };

const SETUP_HINT =
  'Set DATABASE_URL to a real Postgres 16 (include ?sslmode=require), then apply the '
  + 'schema from a machine that can reach it:\n'
  + '  npm run db:deploy';

/**
 * The connection the running application uses. Architecture spec § 7 calls this the
 * pooled URL.
 *
 * Pure, so the rule is testable without a database and without mutating the real process
 * environment.
 */
export function resolveDatabaseConfig(env: EnvLike): DatabaseConfig {
  const url = firstSet(env, POOLED_KEYS);
  if (url) return { driver: 'postgres', url };

  if (isProduction(env)) {
    throw new ConfigError(
      'DATABASE_URL is not set, and this is a production build.\n\n'
      + 'The embedded PGlite database is for local development only. On a serverless host '
      + 'it cannot persist: the filesystem is read-only, and every invocation gets its own '
      + 'container, so sessions and records would vanish between requests.\n\n'
      + SETUP_HINT,
    );
  }

  return { driver: 'pglite' };
}

/**
 * The connection migrations run over. Architecture spec § 7 keeps this separate as
 * DIRECT_URL, and the distinction is load-bearing rather than cosmetic: a pooled
 * connection in transaction mode (pgbouncer, Supabase's 6543 port, Neon's pooler) cannot
 * run the CREATE TYPE, CREATE FUNCTION and CREATE TRIGGER statements in migration 0001.
 * Point DIRECT_URL at the unpooled host.
 */
export function resolveMigrationConfig(env: EnvLike): DatabaseConfig {
  const direct = firstSet(env, DIRECT_KEYS);
  if (direct) return { driver: 'postgres', url: direct };

  // No direct connection given. Falling back to the pooled one is right for a local
  // Postgres, where they are the same thing, and wrong for a managed one — so say so
  // rather than failing later with a syntax error on CREATE TRIGGER.
  const pooled = resolveDatabaseConfig(env);
  if (pooled.driver === 'postgres' && looksPooled(pooled.url)) {
    throw new ConfigError(
      `The only connection available looks like a pooled one (${describeConnection(pooled.url)}).\n\n`
      + 'Migration 0001 contains CREATE TYPE, CREATE FUNCTION and CREATE TRIGGER '
      + 'statements, and a pooler in transaction mode cannot execute them.\n\n'
      + 'Set DIRECT_URL to the unpooled connection — on Supabase that is the session '
      + 'pooler or direct connection on port 5432, not the transaction pooler on 6543.',
    );
  }
  return pooled;
}

/** Transaction-mode poolers announce themselves by port or hostname. */
function looksPooled(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.port === '6543' || /\bpooler\b|\bpgbouncer\b/.test(parsed.hostname)
      || /[?&]pgbouncer=true/.test(url);
  } catch {
    return false;
  }
}

function isProduction(env: EnvLike): boolean {
  return env.NODE_ENV === 'production';
}

/** Host and database only. Never the password, and never logged in full. */
/**
 * Which connection variables are present, by name only — never a value.
 *
 * The names are already public in this repository, and when a deployment reports
 * "not configured" the next question is always whether the variable is missing or
 * whether the deployment predates it. This answers that without a Vercel login.
 */
export function describeEnvPresence(env: EnvLike): Record<string, boolean> {
  const keys = [...POOLED_KEYS, ...DIRECT_KEYS] as readonly (keyof EnvLike)[];
  return Object.fromEntries(keys.map((k) => [k, Boolean(env[k]?.trim())]));
}

export function describeConnection(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname}`;
  } catch {
    return 'an unparseable connection string';
  }
}

/**
 * The origin a SIGN-IN LINK points at, and it is never the one the request asked for.
 *
 * WHAT WAS WRONG, IN BOTH APPLICATIONS. `app/login/page.tsx` built the link from the
 * `Host` header:
 *
 *   const host = h.get('host') ?? 'localhost:3000';
 *   const proto = h.get('x-forwarded-proto') ?? 'http';
 *
 * `Host` is supplied by whoever makes the request. So a request to either deployment
 * carrying `Host: attacker.example` for an operator's or a household's address causes
 * this software to mint a REAL single-use token, write it to `auth_tokens` or
 * `portal_invites`, and email the rightful owner a link to the attacker's server. The
 * recipient sees their own address in the From and a link that works; clicking it hands
 * the token over, and the attacker spends it within the fifteen minutes. Nothing in the
 * audit log distinguishes that from an ordinary sign-in, because as far as the database
 * is concerned it was one.
 *
 * It needs no XSS, no interception and no guessing: one HTTP request with one header
 * changed. Both repositories already held `CONSOLE_URL` and `PORTAL_URL` for exactly
 * this, used by four operator scripts, and the pages that mint tokens were the two
 * places that did not read them.
 *
 * WHY THIS TAKES NO REQUEST ARGUMENT. The safe implementation is not "validate the
 * header against an allow-list" — that is the same code with a filter somebody can get
 * subtly wrong, and `x-forwarded-host`, `x-forwarded-proto` and a bare `Host` are three
 * surfaces rather than one. A deployment knows its own address without being told, so
 * this function cannot be handed one. There is no parameter to get wrong.
 *
 * WHY IT REFUSES ON A DEPLOYMENT rather than falling back to localhost. The same
 * argument `portalOrigin()` in the console makes: a link to `http://localhost:3000` sent
 * to an operator is not a broken feature, it is a token issued and a compliance record
 * written on a day nobody could have signed in. Refusing names the missing variable;
 * the fallback leaves somebody comparing timestamps months later.
 */
export interface OriginEnvLike {
  NODE_ENV?: string | undefined;
  CONSOLE_URL?: string | undefined;
  PORTAL_URL?: string | undefined;
  NEXT_PUBLIC_SITE_URL?: string | undefined;
  /*
   * Set by Vercel from the project, not from the request, so it is as trustworthy as
   * anything in the environment. Reading it means a correctly deployed application mints
   * working links with nothing set by hand, which is what keeps the refusal above from
   * being the common case.
   */
  VERCEL_PROJECT_PRODUCTION_URL?: string | undefined;
}

/** Which application's front door the link is for. */
export type SignInApp = 'console' | 'portal';

const ORIGIN_KEYS: Record<SignInApp, readonly (keyof OriginEnvLike)[]> = {
  console: ['CONSOLE_URL'],
  portal: ['PORTAL_URL', 'NEXT_PUBLIC_SITE_URL'],
};

const LOCAL_ORIGIN: Record<SignInApp, string> = {
  console: 'http://localhost:3000',
  portal: 'http://localhost:3003',
};

export function signInOrigin(env: OriginEnvLike, app: SignInApp): string {
  const named = ORIGIN_KEYS[app];
  const configured = firstSet(env as EnvLike, named as readonly (keyof EnvLike)[]);
  if (configured) return normaliseOrigin(configured, named[0]!);

  const fromPlatform = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (fromPlatform) {
    return normaliseOrigin(
      /^https?:\/\//.test(fromPlatform) ? fromPlatform : `https://${fromPlatform}`,
      'VERCEL_PROJECT_PRODUCTION_URL',
    );
  }

  if (env.NODE_ENV === 'production') {
    throw new ConfigError(
      `No sign-in link can be issued: ${named.join(' and ')} ${named.length > 1 ? 'are' : 'is'} `
      + 'unset, and a link must never be built from the Host header of the request that '
      + `asked for it. Set ${named[0]} to this deployment's own origin, including the `
      + 'scheme. Nothing was sent and no token was issued.',
    );
  }
  return LOCAL_ORIGIN[app];
}

/**
 * A scheme, a host, and nothing trailing.
 *
 * `CONSOLE_URL=console.example.com` is the ordinary way this is mis-set, and it produces
 * `console.example.com/invite/…` — a RELATIVE path in an email, which resolves against
 * nothing and is unclickable. A mis-set variable should say so where it is set, not
 * arrive as a link that does not work.
 */
function normaliseOrigin(value: string, name: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch {
    throw new ConfigError(
      `${name} is not a URL: it must include the scheme, as in https://example.com. `
      + 'Nothing was sent and no token was issued.',
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ConfigError(
      `${name} must be an http or https origin. Nothing was sent and no token was issued.`,
    );
  }
  return trimmed;
}
