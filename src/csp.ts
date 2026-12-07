/**
 * The Content-Security-Policy both applications send, and why each directive is there.
 *
 * WHAT WAS MISSING. Neither deployment sent one. `Referrer-Policy`,
 * `X-Content-Type-Options` and `X-Frame-Options` were set in both `next.config.ts`
 * files, and HSTS came from Vercel rather than from anything in these repositories — so
 * the three headers that were present are the three that do not constrain script.
 *
 * What that leaves open is not abstract. One application takes unauthenticated input on
 * three public forms and renders it back to an operator on the other side; the other
 * hands households a session that reads their case, their provider's details and the
 * door code of a house. React escapes what it renders, and a CSP is the control that
 * still holds when something gets through it — an injected `<script>`, a `javascript:`
 * href, a dependency that starts phoning home in a patch release.
 *
 * WHY A NONCE AND NOT A HASH LIST. Next's App Router inlines the hydration payload in a
 * `<script>` on every page, and the content differs per render, so a hash list is a hash
 * list of one render. Next reads the `Content-Security-Policy` header, finds the nonce,
 * and puts it on its own scripts; a middleware generates it per request. `'strict-dynamic'`
 * then extends the trust to the chunks those scripts load, which is what keeps the policy
 * from needing a list of build-hashed filenames.
 *
 * `'unsafe-inline'` IS IN `script-src` ON PURPOSE AND IS INERT. A browser that
 * understands nonces ignores it (CSP3 § 6.7.3.2: a nonce or `strict-dynamic` makes
 * `unsafe-inline` a no-op). A browser too old to understand either would otherwise get
 * a page with no script at all. It buys backward compatibility and gives up nothing on
 * anything current, which is the documented recipe rather than an exception to it.
 *
 * `style-src` KEEPS `'unsafe-inline'` AND THAT IS A REAL CONCESSION. Both applications
 * set colours and spacing through `style={{ … }}` props in hundreds of places — it is
 * how the design system's tokens reach the page — and a style ATTRIBUTE cannot carry a
 * nonce. Nonce-ing stylesheets while attributes stay open would read stricter than it
 * is. The exposure from inline style is layout and exfiltration-by-selector, not code
 * execution, and it is written here rather than left to be inferred.
 */
export interface CspOptions {
  /** The per-request nonce, base64. */
  nonce: string;
  /**
   * Development needs `'unsafe-eval'`: React Refresh evaluates the modules it swaps.
   * Production must not have it, which is why this is a parameter and not a check of
   * `NODE_ENV` inside the policy — a deployment that got this wrong would be a policy
   * with `unsafe-eval` and nothing to notice it, so the caller states it and
   * `tests/csp.test.ts` asserts the production shape.
   */
  dev?: boolean;
}

export function contentSecurityPolicy({ nonce, dev = false }: CspOptions): string {
  const script = [
    `'self'`,
    `'nonce-${nonce}'`,
    `'strict-dynamic'`,
    `'unsafe-inline'`,
    ...(dev ? [`'unsafe-eval'`] : []),
  ];
  const directives: [string, string[]][] = [
    // Everything not named below. Named ones follow, so this is the floor rather than
    // the whole policy.
    ['default-src', [`'self'`]],
    ['script-src', script],
    ['style-src', [`'self'`, `'unsafe-inline'`]],
    // `data:` for inline SVG and favicons; `blob:` because a document the portal hands
    // back is rendered from an object URL.
    ['img-src', [`'self'`, 'data:', 'blob:']],
    ['font-src', [`'self'`, 'data:']],
    // Both applications talk to their own origin and nothing else. There is no
    // analytics, no error reporter and no font CDN in either dependency tree, which is
    // what makes this line honest rather than aspirational.
    ['connect-src', [`'self'`]],
    // No plugins, ever. `object-src 'none'` is the one directive with no legitimate use
    // left in a modern application.
    ['object-src', [`'none'`]],
    // A `<base>` tag an attacker controls re-points every relative URL on the page,
    // including the form action a household's details are posted to.
    ['base-uri', [`'self'`]],
    // The one that matters most to these two applications: a form on either of them may
    // only post to itself. An injected form action is how a sign-in page becomes a
    // credential collector.
    ['form-action', [`'self'`]],
    // The modern `X-Frame-Options: DENY`, which both configs also still send for
    // browsers that only know the old one. Clickjacking a portal is clickjacking a
    // revoke button.
    ['frame-ancestors', [`'none'`]],
    ['frame-src', [`'none'`]],
    ['worker-src', [`'self'`, 'blob:']],
    ['manifest-src', [`'self'`]],
  ];
  const policy = directives.map(([name, values]) => `${name} ${values.join(' ')}`);
  // Not in development: a localhost page would try to upgrade to https and fail.
  if (!dev) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

/** A fresh nonce. Web Crypto, because middleware runs on the edge runtime. */
export function cspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
