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
  /**
   * The per-request nonce, base64 — or null for a route whose HTML is a build artifact.
   *
   * THIS IS NOT A CONVENIENCE, AND IT WAS MEASURED BEFORE IT WAS BELIEVED. A nonce in
   * `script-src` makes `'unsafe-inline'` inert, which is the point of it; and Next only
   * injects the nonce into the HTML of a route it renders per request. A PRERENDERED
   * route is served from the full-route cache, so its HTML carries no nonce while the
   * header demands one.
   *
   * Built and served locally to check rather than reasoned about: the public site's
   * homepage came back `x-nextjs-prerender: 1` with fifteen inline scripts and not one
   * `nonce=` attribute, while `/enquire`, which is server-rendered, had the nonce on
   * every one. With a nonce in the header that homepage would have rendered perfectly
   * and done nothing at all — no hydration, no client component, no error on the server.
   * A policy that silently turns off half a website is worse than the policy it
   * replaced.
   *
   * So a nonce goes to the routes that are rendered per request, which in both
   * applications is every route that reads a cookie or a row — the signed-in surfaces,
   * the sign-in pages and the API — and the prerendered marketing pages get
   * `'unsafe-inline'` instead. What that gives up is the inline-script defence on HTML
   * that contains no request data at all: it is fixed at build time, so injecting into
   * it means compromising the build, which no CSP defends against. Everything else in
   * the policy still applies to those pages.
   */
  nonce: string | null;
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
  const script = nonce
    ? [
      `'self'`,
      `'nonce-${nonce}'`,
      /*
       * Extends the trust to the chunks a nonced script loads, which is what keeps this
       * from needing a list of build-hashed filenames. It also makes `'self'` inert for
       * script loading, so a nonce and `strict-dynamic` go together or not at all —
       * `'self'` alone with `strict-dynamic` would block every `/_next/static` chunk.
       */
      `'strict-dynamic'`,
      // Inert beside a nonce in any browser that understands either. See above.
      `'unsafe-inline'`,
      ...(dev ? [`'unsafe-eval'`] : []),
    ]
    : [
      `'self'`,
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

/**
 * Which routes are rendered per request, and therefore may be nonced.
 *
 * Route GROUPS rather than paths, and read against the start of the pathname, because
 * the decision belongs to the surface rather than to the page: everything under
 * `/portal` reads a household's rows, everything under `/pro` reads a provider's, and a
 * screen added to either next year inherits the strict policy without anybody
 * remembering to add it here. The prerendered marketing pages are the ones left out,
 * and `CCN-external: tests/csp.test.ts` asserts that every non-marketing route group in
 * the application appears in this list.
 *
 * `/api` is here because a route handler is always per-request. It renders no HTML, so
 * the nonce is irrelevant to it and the strict policy costs it nothing.
 */
export const PER_REQUEST_PREFIXES = [
  '/portal', '/portal-file', '/pro', '/partner', '/invite', '/login', '/api',
  '/today', '/intake', '/roster', '/applications', '/cases', '/match', '/requests',
  '/submissions', '/partners', '/compliance', '/measure', '/register', '/rates',
  '/advertising', '/audit', '/people',
  /*
   * TWO MARKETING ROUTES THAT ARE NOT PRERENDERED, and they are the two that take
   * health details. Each declares `dynamic = 'force-dynamic'`:
   *
   *   /enquire  the enquiry form — care type, urgency, pattern, and a free-text note
   *             about somebody's parent
   *   /refer    the partner referral form — client initials and a consent confirmation,
   *             and it reads the partner session
   *
   * They were absent from this list, so `rendersPerRequest()` returned false, the
   * middleware passed `nonce: null`, and they received `script-src 'self'
   * 'unsafe-inline'` instead of `'nonce-…' 'strict-dynamic'` — the weak policy, on the
   * two highest-value public surfaces in the application.
   *
   * The comment forty lines above this one cites `/enquire` as its own worked example of
   * a page that DOES get the nonce. The documentation and the behaviour disagreed, which
   * is how it stayed invisible: a reader checking whether the enquiry form is covered
   * finds a confident answer in the right file, and the answer was wrong.
   *
   * AND NOT `/care`, WHICH LOOKS IDENTICAL AND IS NOT. `/care` is dynamic, but
   * `/care/[service]/[area]` under it is PRERENDERED — ten pages from
   * `generateStaticParams`, each carrying a JSON-LD block with no nonce in its HTML. A
   * prefix match here would hand those ten a strict policy they cannot satisfy and their
   * structured data would be dropped. `CCN-external: tests/csp.test.ts` holds that as
   * "keeps /care out of the strict list, and this is the trap", and it caught this
   * addition on the first run. A prefix is safe only where every route beneath it
   * renders the same way, and this is the one place in the application where that is
   * not true.
   */
  '/enquire', '/refer',
] as const;

/**
 * True when this pathname is served by a per-request render, so a nonce will reach the
 * HTML. The console's own screens are in the list above as well, which is why this is
 * one function rather than one per application: both middlewares ask the same question
 * and a second copy of the answer is a second thing to keep in step.
 */
export function rendersPerRequest(pathname: string): boolean {
  return PER_REQUEST_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
