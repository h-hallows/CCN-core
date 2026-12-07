/**
 * The policy both deployments send. Neither sent one at all until 6 December 2026.
 *
 * The three headers that were present in both `next.config.ts` files —
 * `Referrer-Policy`, `X-Content-Type-Options`, `X-Frame-Options` — are the three that do
 * not constrain script, and HSTS came from Vercel rather than from code. So this is the
 * first control in either repository that says what may execute on a page.
 *
 * The assertions are about the SHAPE rather than the exact string, because the string
 * will grow a directive the day either application loads something from anywhere else.
 * What must not change quietly is which escapes are permitted and where.
 */
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, cspNonce } from '../src/csp';

/** Parsed back into directives, which is how a browser reads it. */
function parse(policy: string): Map<string, string[]> {
  return new Map(policy.split(';').map((part) => {
    const [name, ...values] = part.trim().split(/\s+/);
    return [name!, values] as const;
  }));
}

const NONCE = 'dGVzdC1ub25jZS0xMjM0';

describe('the production policy', () => {
  const policy = contentSecurityPolicy({ nonce: NONCE });
  const d = parse(policy);

  it('carries the nonce the middleware generated, so Next can use it', () => {
    /*
     * Next reads this header, finds the nonce and puts it on its own inline scripts. A
     * policy without one means the hydration payload is blocked and every client
     * component on the page is dead — a failure that shows up as a page that renders
     * and does nothing, which is why this is asserted first.
     */
    expect(d.get('script-src')).toContain(`'nonce-${NONCE}'`);
    expect(d.get('script-src')).toContain(`'strict-dynamic'`);
  });

  it('never permits eval in production', () => {
    /*
     * The one directive that must differ between development and a deployment, and the
     * reason `dev` is a parameter rather than a read of NODE_ENV inside the policy: a
     * deployment that got that check wrong would send `unsafe-eval` with nothing to
     * notice it.
     */
    expect(policy).not.toContain('unsafe-eval');
    expect(contentSecurityPolicy({ nonce: NONCE, dev: true })).toContain(`'unsafe-eval'`);
  });

  it('refuses a form that posts anywhere but here', () => {
    // An injected form action is how a sign-in page becomes a credential collector, and
    // both applications have a sign-in page that emails a working token.
    expect(d.get('form-action')).toEqual([`'self'`]);
  });

  it('refuses a base tag, a plugin and a frame', () => {
    // `<base>` re-points every relative URL on the page, the form action included.
    expect(d.get('base-uri')).toEqual([`'self'`]);
    expect(d.get('object-src')).toEqual([`'none'`]);
    expect(d.get('frame-ancestors')).toEqual([`'none'`]);
  });

  it('talks to its own origin and nowhere else', () => {
    /*
     * True of both dependency trees today — no analytics, no error reporter, no font
     * CDN. Asserted so that adding one is a change to this line rather than a request
     * that silently fails in a browser and succeeds in the developer's.
     */
    expect(d.get('connect-src')).toEqual([`'self'`]);
    expect(d.get('default-src')).toEqual([`'self'`]);
  });

  it('upgrades insecure requests on a deployment and not on a laptop', () => {
    expect(policy).toContain('upgrade-insecure-requests');
    expect(contentSecurityPolicy({ nonce: NONCE, dev: true }))
      .not.toContain('upgrade-insecure-requests');
  });

  it('keeps unsafe-inline for style, and says so rather than implying otherwise', () => {
    /*
     * A real concession, written down. Both applications set tokens through
     * `style={{ … }}` in hundreds of places and a style ATTRIBUTE cannot carry a nonce,
     * so nonce-ing stylesheets while attributes stayed open would read stricter than it
     * is. What it gives up is layout and exfiltration-by-selector, not execution.
     */
    expect(d.get('style-src')).toContain(`'unsafe-inline'`);
    // And the concession is not quietly extended to script: `unsafe-inline` is there
    // too, inert beside a nonce, and `unsafe-eval` is not.
    expect(d.get('script-src')).toContain(`'unsafe-inline'`);
  });
});

describe('the nonce', () => {
  it('is different every time, which is the whole of its value', () => {
    const many = new Set(Array.from({ length: 200 }, () => cspNonce()));
    expect(many.size).toBe(200);
  });

  it('is long enough to be unguessable and valid in a header', () => {
    const nonce = cspNonce();
    // 16 bytes, base64. Shorter than this and a nonce is a thing to brute force within
    // one page's lifetime.
    expect(nonce.length).toBeGreaterThanOrEqual(22);
    expect(nonce).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    // A semicolon or a space would end the directive early and change the policy.
    expect(nonce).not.toMatch(/[;\s]/);
  });
});
