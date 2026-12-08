/**
 * The funnel, and the small amount of thinking that keeps it honest — work order 04 T70.
 *
 * WHY THE SHAPE LIVES IN CORE. Two applications touch these rows: the public site
 * writes them from an unauthenticated route, and the console reads them into a funnel.
 * If each repository kept its own idea of what an event is, the day somebody renames
 * `inquiry_submitted` on the write side the console's conversion rate silently becomes
 * zero — and a funnel that reads zero looks like a traffic problem, not a bug. One list,
 * imported by both, and `tests/events.test.ts` asserts it matches the database enum.
 *
 * WHY THE FUNNEL IS COMPUTED HERE RATHER THAN IN SQL. The interesting part of a funnel
 * is not the counts, it is the DIVISION — and a division on small numbers is where
 * measurement starts lying. Part VI.2 of the review is explicit that there is no
 * baseline worth trusting yet, so a "4% conversion" printed from one submitted enquiry
 * out of twenty-five starts is worse than no figure at all: somebody will act on it.
 * `conversion()` refuses below a floor, the same way `p50FirstReferralHours` refuses
 * below eight samples.
 */

/**
 * The eight. Adding a ninth takes a migration, which is the point: a free-text event
 * name is how a funnel becomes an unbounded log of whatever a front-end author thought
 * of that week.
 */
export const SITE_EVENT_NAMES = [
  'inquiry_started',
  'inquiry_abandoned',
  'inquiry_submitted',
  'phone_revealed',
  'phone_tapped',
  'cost_page_band_viewed',
  'disclosure_viewed',
  'rereferral_copy_viewed',
] as const;

export type SiteEventName = (typeof SITE_EVENT_NAMES)[number];

export function isSiteEventName(value: unknown): value is SiteEventName {
  return typeof value === 'string'
    && (SITE_EVENT_NAMES as readonly string[]).includes(value);
}

/**
 * The fields an abandonment may name, and nothing else.
 *
 * WHY A FIXED LIST RATHER THAN "whatever the input's name attribute says". The field
 * name arrives from a browser on an unauthenticated route, and a route that stores
 * arbitrary caller-supplied strings in a column is a route that stores whatever anybody
 * posts to it. The list is the enquiry form's own fields; a field added to the form and
 * not added here reports as `null`, which reads as "we do not know where they stopped" —
 * honest, and visibly incomplete, which is the failure mode to prefer.
 *
 * `message` is on the list and is the one worth watching: it is the only free-text
 * field, it is optional, and if abandonment clusters there the form is asking for an
 * essay from somebody who is in a hurry.
 */
export const ABANDON_FIELDS = [
  'careType', 'area', 'urgency', 'patternNote', 'startNote',
  'name', 'relationship', 'phone', 'email', 'paymentMethod', 'message',
] as const;

export type AbandonField = (typeof ABANDON_FIELDS)[number];

export function isAbandonField(value: unknown): value is AbandonField {
  return typeof value === 'string'
    && (ABANDON_FIELDS as readonly string[]).includes(value);
}

/**
 * A path the table will accept: rooted, no query string, no fragment, bounded.
 *
 * The query string is refused rather than stripped. Stripping would be friendlier and
 * is the wrong behaviour: a caller that sent one intended to send it, and a route that
 * quietly discards part of its input teaches the front end that it can send anything.
 */
export function isEventPath(value: unknown): value is string {
  return typeof value === 'string'
    && value.startsWith('/')
    && value.length <= 512
    && !value.includes('?')
    && !value.includes('#')
    && !/[\s\u0000-\u001f]/.test(value);
}

/**
 * A visit id the table will accept.
 *
 * Bounded both ways: long enough that two visits in the same minute do not collide,
 * short enough that it cannot be used as a smuggling channel for something the caller
 * would rather have stored. Hex only, because the only thing that should ever be in it
 * is `crypto.randomUUID()` with the dashes taken out.
 */
export function isVisitId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8,64}$/.test(value);
}

export interface SiteEventInput {
  name: SiteEventName;
  path: string;
  visit: string;
  field: AbandonField | null;
}

/**
 * Everything the write route is allowed to believe about its input.
 *
 * Returns the row or a reason, rather than throwing: the route answers 204 either way
 * (see `app/api/event/route.ts` for why a measurement endpoint must not report its own
 * failures to the caller), and a thrown error in that position would be caught and
 * discarded, which is a worse way to write the same thing.
 */
export function readSiteEvent(body: unknown): SiteEventInput | { reason: string } {
  if (typeof body !== 'object' || body === null) return { reason: 'not an object' };
  const raw = body as Record<string, unknown>;
  if (!isSiteEventName(raw.name)) return { reason: 'unknown event name' };
  if (!isEventPath(raw.path)) return { reason: 'path is not a bare route' };
  if (!isVisitId(raw.visit)) return { reason: 'visit is not an opaque hex id' };

  /*
   * THE FIELD BELONGS TO ONE EVENT. `field` on an `inquiry_submitted` would be
   * meaningless and on a `phone_tapped` would be a free column somebody could put
   * anything in; the only question it answers is where an abandonment stopped.
   */
  if (raw.name !== 'inquiry_abandoned') {
    if (raw.field !== undefined && raw.field !== null) {
      return { reason: 'only an abandonment names a field' };
    }
    return { name: raw.name, path: raw.path, visit: raw.visit, field: null };
  }
  if (raw.field === undefined || raw.field === null) {
    return { name: raw.name, path: raw.path, visit: raw.visit, field: null };
  }
  if (!isAbandonField(raw.field)) return { reason: 'not a field of the enquiry form' };
  return { name: raw.name, path: raw.path, visit: raw.visit, field: raw.field };
}

/**
 * Below this many starts, the funnel reports counts and refuses to divide them.
 *
 * Twenty-five rather than the response sample's eight, because this is a ratio of two
 * counts and a ratio is noisier than a median. At twenty-five starts a single extra
 * submission moves the figure four points, which is still bad and is about as good as
 * a pre-launch site is going to get.
 */
export const MIN_FUNNEL_SAMPLE = 25;

export interface FunnelCounts {
  started: number;
  abandoned: number;
  submitted: number;
  phoneRevealed: number;
  phoneTapped: number;
  costBandViewed: number;
  disclosureViewed: number;
  rereferralCopyViewed: number;
}

export type Conversion =
  | { known: true; percent: number; of: number }
  | { known: false; of: number; need: number };

/**
 * Submitted over started, or a refusal.
 *
 * Deliberately NOT `submitted / (started + submitted)` or any other denominator that
 * flatters the number. A submission without a start means JavaScript did not run, which
 * is worth knowing on its own and is reported separately rather than folded in.
 */
export function conversion(counts: FunnelCounts): Conversion {
  if (counts.started < MIN_FUNNEL_SAMPLE) {
    return { known: false, of: counts.started, need: MIN_FUNNEL_SAMPLE };
  }
  return {
    known: true,
    percent: Math.round((counts.submitted / counts.started) * 1000) / 10,
    of: counts.started,
  };
}

/**
 * Where people stop, worst field first.
 *
 * Counts only — no percentage, for the same reason as above and more so: an abandonment
 * is split across eleven fields, so each one's sample is a fraction of an already small
 * number. The ordering is the finding; the figure beside it is context.
 */
export function abandonmentByField(
  rows: readonly { field: string | null; count: number }[],
): { field: AbandonField | 'unknown'; count: number }[] {
  const tally = new Map<AbandonField | 'unknown', number>();
  for (const row of rows) {
    const key = isAbandonField(row.field) ? row.field : 'unknown';
    tally.set(key, (tally.get(key) ?? 0) + row.count);
  }
  return [...tally.entries()]
    .map(([field, count]) => ({ field, count }))
    .sort((a, b) => b.count - a.count || a.field.localeCompare(b.field));
}

/**
 * The one interpretation note the work order asks for by name — T71.
 *
 * "Somebody who reads the cost page and does not enquire has not necessarily been lost
 * on price; they may have been answered." That sentence exists because the obvious
 * reading of a high cost-page view with low conversion is "our rates are scaring people
 * off", and acting on it means putting prices on the site — which this registry cannot
 * do, because the rate is the provider's and is negotiated with the household (I5). The
 * note ships beside the figure rather than in a wiki, because the figure will outlive
 * anybody's memory of what it does not mean.
 */
export const COST_PAGE_NOTE =
  'A cost-page view that is not followed by an enquiry is not evidence of a price '
  + 'objection. The page exists to explain how the rate is set and who sets it, and '
  + 'somebody who reads it and leaves may have had their question answered. Read this '
  + 'figure as reach, not as loss.';

/**
 * And the matching one for the phone, which is the other figure that invites a wrong
 * conclusion. A revealed number that is never tapped looks like a failure and is
 * usually a desktop reader writing it down.
 */
export const PHONE_NOTE =
  'A number revealed and not tapped is not a lost caller. On a desktop the tap target '
  + 'does nothing useful and the reader writes the number down or dials it on a '
  + 'handset, which this platform cannot see and should not try to.';
