/**
 * Every claim the platform makes, and what makes each one true.
 *
 * PLAIN JAVASCRIPT, with the types beside it in `registry.d.mts`. The R21 lint rule
 * reads this register to know which claim ids exist, and `ccn-lint` runs from plain
 * `node` with no loader — pointed at a `.ts` file inside `node_modules` Node refuses to
 * strip types at all:
 *
 *   ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING … src/claims/registry.ts
 *
 * which is how this file came to be `.mjs`. `src/lint/forbidden.mjs` is the same shape
 * for the same reason, and the two are the only modules in this package that a plain
 * node process has to be able to import.
 *
 * THE RULE FOR ADDING ONE. A sentence that asserts something about this service may not
 * be written into a page. It is registered here with a binding, and the page renders
 * `<Claim id="…" />`. There is no third option: an unregistered assertion is deleted,
 * not grandfathered, and `tests/claims.test.ts` plus the R21 lint rule are what make
 * that true rather than aspirational.
 *
 * THE FOUR SENTENCES THIS EXISTS BECAUSE OF, from the live WordPress property:
 *
 *   "to ensure total safety, compliance, and clinical competence"   — unbindable
 *   "fully insured"                                                 — unbindable
 *   "securing the best rates"                                       — unbindable
 *   "we verify active California state licenses"                    — BINDABLE, and true
 *
 * The first three are deleted rather than registered, and they are in the lint's
 * forbidden list as well, because deletion without a gate is a sentence somebody retypes.
 * The fourth is registered below as `screening.board-verified`, bound to the § 1812.528
 * inspection record — so the day the inspections stop, the sentence stops rendering.
 * That is the behaviour the whole register exists for: the claim goes dark at the moment
 * it became false, rather than at the moment somebody notices.
 */

/**
 * Ninety days, in the one place the recency of a practice claim is decided.
 *
 * A dated interval rather than "any record ever": a registry that inspected licences in
 * 2024 and stopped is a registry whose claim is false now, and "we verify" is in the
 * present tense. Written as SQL because the binding is SQL, and `now()` as an INSTANT
 * rather than a calendar date, which is the one form `src/testing/sqlClock.ts` permits.
 */
/*
 * REMOVED, AND THE REMOVAL IS THE POINT. `RECENT` was declared here with nine lines
 * explaining that it is "the one place the recency of a practice claim is decided", and
 * `grep -rn RECENT src/` returned only its own declaration. It bound nothing.
 *
 * A constant that is documented as a control and referenced nowhere is worse than no
 * constant: a reader checking whether the recency of these claims is decided anywhere
 * finds a confident answer, and the answer is false. The recency question is now
 * answered where it belongs, in the predicate of the claim it applies to, which says
 * why it needs no interval.
 */

export const CLAIMS = [
  /* -------------------------------------------------------------------------------
   * recorded — bound to the existence of compliance records
   * ------------------------------------------------------------------------------- */
  {
    id: 'screening.board-verified',
    text: 'Before we refer anyone, we inspect their California licence or certification, '
      + 'note its expiry date, and record who checked it and when.',
    kind: 'recorded',
    /*
     * § 1812.528 is the duty and § 1812.533(b)(1) is the advertising exposure, and they
     * are the same fact seen from two directions. Binding the marketing sentence to the
     * compliance record is what makes them impossible to separate.
     */
    exposure: ['Civ. Code § 1812.528', 'Civ. Code § 1812.533(b)(1)'],
    binding: {
      via: 'records',
      table: 'credentials',
      /*
       * A UNIVERSAL, SO THE PREDICATE SELECTS THE COUNTEREXAMPLES. This was `minRows: 1`
       * over inspected credentials, and the first run of the build gate against the live
       * database failed it: the roster is empty, so there are no inspections, so the
       * sentence "could not be supported". That was the wrong reading. "Before we refer
       * anyone, we inspect their licence" is vacuously true of a registry that has
       * referred nobody, and the thing that would make it false is a nurse's licence on
       * file with no inspection recorded against it.
       *
       * So: the rows that contradict the sentence, and none of them may exist. § 1812.528
       * requires the licence to be inspected and its expiry noted; migration 0004's
       * `nurse_license_inspected` CHECK says the same thing and is NOT VALID, so the rows
       * that predate it are exactly what this counts. The two are the same fact, which is
       * the point — the marketing sentence and the statutory duty cannot come apart.
       */
      /*
       * WIDENED TWICE, BECAUSE THE PREDICATE PROVED LESS THAN THE SENTENCE SAYS.
       *
       * It counted `rn_license` and `lvn_license` only. The sentence says "licence or
       * certification", and `required_credentials()` makes `cna_cert`, `hca_registry`,
       * `tb_clearance`, `cpr_bls` and `live_scan` required for the other provider types
       * — so a CNA certification on file with no inspection was not a counterexample to
       * a claim that `/vetting` and `/` both assert covers it. Now the test is "required
       * for this provider", read from the same function the bench trigger reads, so the
       * claim and the eligibility rule cannot come apart.
       *
       * And it never tested `inspected_by`, which the sentence names in as many words:
       * "record who checked it". The column exists and is nullable.
       *
       * NO RECENCY CLAUSE, and that is now a decision rather than an omission. A
       * `RECENT` constant was declared above with nine lines about the recency of a
       * practice claim and referenced nowhere. Per-credential re-inspection on a cycle
       * is a commitment nobody has made, and binding the sentence to one would make it
       * go dark for a reason the sentence does not claim. What makes "we inspect" live
       * in the present tense is that this predicate counts EVERY required credential on
       * file: a registry that stops inspecting accumulates counterexamples from the next
       * nurse onward, and the claim goes dark on its own.
       */
      predicate: `credentials.deleted_at IS NULL
                  AND (credentials.inspected_at IS NULL
                       OR credentials.inspected_expiry_noted IS NULL
                       OR credentials.inspected_by IS NULL)
                  AND EXISTS (
                    SELECT 1 FROM providers p
                     WHERE p.id = credentials.provider_id
                       AND p.deleted_at IS NULL
                       AND credentials.type = ANY (
                         required_credentials(p.type, p.transports)))`,
      maxRows: 0,
    },
    /*
     * `/partner/sheet` IS A PDF, AND THAT IS THE POINT OF LISTING IT. T59 asks for a
     * one-page handout a care manager can give a family, and a handout is the surface
     * most likely to drift: it gets written once, mailed as an attachment, and is still
     * in somebody's drawer two years after the page it was copied from changed. So it
     * is not written. `lib/claimSheet.ts` in ccn-external assembles it from claim ids
     * and refuses any id this register does not permit on that surface, which makes the
     * document a rendering of the register rather than a copy of it.
     */
    /*
     * `/apply` ADDED. The provider application form retyped this sentence twice, in the
     * hint on its licence field — "We check it against the Board of Registered Nursing
     * or the BVNPT, and we look at the licence itself before you are referred to
     * anyone." That is this claim, in a nurse's own words, on the one surface where the
     * nurse being screened reads it.
     *
     * Rendering it from the register rather than retyping it is the whole point: the
     * sentence goes dark the month the inspections stop, on the application form as well
     * as on the marketing pages.
     */
    surfaces: ['/', '/apply', '/how-it-works', '/vetting', '/partner/sheet',
      '/partner/standing'],
    review: 'monthly',
    owner: 'operator',
  },

  /* -------------------------------------------------------------------------------
   * measured — bound to a live query, and withheld until the measurement supports it
   * ------------------------------------------------------------------------------- */
  {
    id: 'response.first-referral-24h',
    text: 'A nurse or caregiver introduced within 24 hours.',
    kind: 'measured',
    exposure: ['Civ. Code § 1812.533(b)(1)'],
    binding: {
      via: 'query',
      fn: 'p50FirstReferralHours',
      nullable: false,
      staleAfterDays: 45,
      /*
       * THE COMPARISON IS THE POINT. The work order says that if p50 comes back at 38
       * hours the claim text changes to match the measurement — and without a predicate
       * on the VALUE the register would enforce only that somebody is still measuring,
       * while a sentence promising 24 kept rendering at 38. The sentence and the
       * threshold live on the same screen so they cannot drift apart.
       */
      mustSatisfy: '<= 24',
    },
    /*
     * `/partner/sheet` IS LISTED WHILE THE CLAIM IS WITHHELD, and this is the one entry
     * where that combination means something. The T59 handout asks for this section and
     * gets nothing, because a withheld claim renders nowhere — so the sheet has six
     * sections today and seven the day the measurement supports a sentence, with nobody
     * editing a document. A surface list on a withheld claim is where it WILL render,
     * and this one was added by the sheet builder refusing to put it on a surface the
     * register had not named.
     */
    surfaces: ['/', '/how-it-works', '/partner/sheet'],
    review: 'monthly',
    owner: 'operator',
    /*
     * REGISTERED AND WITHHELD, deliberately. The work order recommends publishing a
     * response-time claim because nobody in the category has one; the moment it is
     * published § 1812.533(b)(1) attaches, and a response-time promise nobody measures
     * is the same shape as "total safety". So the obligation is recorded here now, and
     * the sentence does not render until `p50FirstReferralHours` returns a number with
     * at least eight cases behind it that actually satisfies 24 hours.
     *
     * This is the clearest test of whether the register is real: if this claim ships
     * before its measurement, the register is decoration.
     */
    withheldUntil: 'p50FirstReferralHours returns a supported figure — work order 04 §15',
  },

  /* -------------------------------------------------------------------------------
   * structural — true by construction, bound to the test that constructs it
   * ------------------------------------------------------------------------------- */
  {
    id: 'model.direct-contracting',
    text: 'You choose the nurse or caregiver you wish to engage, and you contract and '
      + 'pay that person directly.',
    kind: 'structural',
    exposure: ['Civ. Code § 1812.5095(b)', 'Unemp. Ins. Code § 687.2'],
    /*
     * RE-BOUND, because the old binding substantiated the least of its own text and this
     * is the most widely rendered claim on the platform — `surfaces: ['*']`, plus section
     * 2 of the T59 handout, "Who you are hiring".
     *
     * It was bound to `I5.rates-provider-set`, which asserts that `providers.rate_hourly`
     * has no column default and that no column is named like a suggested or capped rate.
     * True, and about the RATE. The sentence here is about who contracts and who pays,
     * and the old binding said nothing whatever about either.
     *
     * The database answers it directly: `cases.fee_charged_to` carries
     * `CHECK (fee_charged_to = 'household')` from 0004, which is I6. A row charging the
     * fee to anybody else is the counterexample to "you contract and pay that person
     * directly", and there cannot be one.
     *
     * `I5.rates-provider-set` now binds `model.rate-not-set-by-us` below, where it
     * proves the whole sentence and nothing less.
     */
    binding: {
      via: 'records',
      table: 'cases',
      predicate: `deleted_at IS NULL AND fee_charged_to <> 'household'`,
      maxRows: 0,
    },
    surfaces: ['*'],
    review: 'on-change',
    owner: 'counsel',
  },
  {
    /*
     * THE SINGLE HIGHEST-VALUE REGISTRATION AVAILABLE when this was written: six
     * renderings of this sentence across the site and the portals, an existing test that
     * proves exactly it, and no register entry at all.
     *
     * `model.direct-contracting` says the household contracts and pays directly. It says
     * nothing about the registry not setting the price, which is the § 1812.5095(b)(3)
     * and § 687.2(c) factor and the thing a nurse and a family each care about from
     * opposite directions. The sentence was on /pricing, /for-providers, /how-it-works,
     * /pro/rate, /portal/provider/[id] and /terms, as six independently typed
     * paragraphs.
     */
    id: 'model.rate-not-set-by-us',
    text: 'We do not set, suggest or cap what anybody charges. The rate is the '
      + 'provider\u2019s own and stays negotiable between you and them.',
    kind: 'structural',
    exposure: ['Civ. Code § 1812.5095(b)(3)', 'Unemp. Ins. Code § 687.2(c)'],
    binding: { via: 'test', testId: 'I5.rates-provider-set' },
    surfaces: ['/pricing', '/for-providers', '/how-it-works', '/pro/rate',
      '/portal/provider', '/terms', '/partner/sheet', '/partner/standing'],
    review: 'on-change',
    owner: 'counsel',
  },
  {
    /*
     * § 1812.531. Three pages assert this and each of them asserts a SCHEMA fact —
     * "there is no field in our system that could hold one", "there is nowhere in our
     * records to put one" — which is a stronger thing to say than a policy, and was
     * bound to nothing.
     *
     * The construction behind it is the best in the repository: a two-list sweep over
     * 22 money words against 6 parties in 11 shapes, with four planted columns proving
     * it catches `partner_payment_cents`, `physician_fee_cents`, `finders_bonus_cents`
     * and `honorarium_cents`, and two lawful ones proving it spares `physician_name` and
     * `fee_pct`. It needed a name, which it now has.
     */
    id: 'model.no-referral-payment',
    text: 'There is no payment of any kind for a referral, in either direction. Not to '
      + 'a care manager, a physician, a hospital or a discharge planner, and not from '
      + 'them to us — there is nowhere in our records to put one.',
    kind: 'structural',
    exposure: ['Civ. Code § 1812.531'],
    binding: { via: 'test', testId: 'I6.no-referral-payment' },
    surfaces: ['/refer', '/for-partners', '/partner', '/partner/sheet',
      '/partner/standing'],
    review: 'on-change',
    owner: 'counsel',
  },
  {
    /*
     * The sentence on `/vetting` a reader would most want held to a mechanism, and it
     * has one: migration 0030 is a trigger on `published_shortlist_items` that refuses a
     * deleted, inactive, blocked or lapsed provider, with `required_credentials()`
     * mirrored against `REQUIRED` in src/domain/credentials.ts and a test that fails if
     * the two disagree.
     *
     * "THERE IS NO OVERRIDE" IS THE PART THAT NEEDED THE BINDING. A universal with no
     * exception is the strongest form of claim and the easiest to break quietly — one
     * urgent discharge, one favourite. A trigger cannot be persuaded.
     */
    id: 'screening.lapsed-excluded',
    text: 'Every expiry is tracked, and anyone whose required credential has lapsed is '
      + 'excluded from every short list until it is current again. There is no override '
      + 'for that.',
    kind: 'structural',
    exposure: ['Civ. Code § 1812.528', 'Civ. Code § 1812.533(b)(1)'],
    binding: { via: 'test', testId: 'I12.ineligible-cannot-reach-a-bench' },
    surfaces: ['/vetting', '/how-it-works', '/pro', '/partner/sheet',
      '/partner/standing'],
    review: 'on-change',
    owner: 'operator',
  },
  {
    id: 'model.no-direction',
    text: 'We do not employ, direct or supervise the people we refer.',
    kind: 'structural',
    exposure: [
      'Civ. Code § 1812.5095(b)(3)', 'Civ. Code § 1812.5095(b)(5)',
      'Civ. Code § 1812.5095(b)(6)', 'Civ. Code § 1812.5095(g)',
    ],
    binding: { via: 'test', testId: 'I2.no-work-direction' },
    surfaces: ['*'],
    review: 'on-change',
    owner: 'counsel',
  },
  {
    id: 'model.no-registration-fee',
    text: 'A nurse or caregiver pays us nothing to be on our roster.',
    kind: 'structural',
    /*
     * § 1812.530 bars a registration fee of any kind charged to a nurse, and the schema
     * carries no column that could hold one — which is the construction the sentence
     * describes. Registered because it is the one claim in this file that a reader in
     * the nurses' own forums will check, and it is true.
     */
    exposure: ['Civ. Code § 1812.530'],
    binding: { via: 'test', testId: 'I6.no-provider-charge' },
    surfaces: ['/for-providers', '/partner/sheet', '/partner/standing'],
    review: 'on-change',
    owner: 'counsel',
  },

  {
    id: 'service.rereferral-14d',
    text: 'If the match is not right, tell us within fourteen days and we will introduce '
      + 'further candidates at no additional referral fee.',
    kind: 'structural',
    /*
     * NOTE THE PHRASING: "we will introduce further candidates", never "we will replace
     * them". I4 says the registry cannot end a household–provider relationship, and that
     * is one of the nine factors — so the obligation this sentence creates is the next
     * introduction, which is the only obligation the registry can lawfully have. The
     * household ends its own arrangement.
     *
     * Bound to the trigger that enforces the fee behaviour, so the sentence and the
     * system cannot diverge: migration 0053 refuses `fee_charged` inside the window, and
     * `tests/rereferral.test.ts` drives it at the database.
     */
    exposure: ['Civ. Code § 1812.533(b)(1)', 'Civ. Code § 1812.5095(b)(9)'],
    binding: { via: 'test', testId: 'T61.no-fee-in-window' },
    /*
     * `/` AND `/enquire` ADDED, and they are the reason this claim exists at all.
     *
     * This is the single strongest thing the registry offers a household, and it was
     * question seven of eight in an FAQ a thousand pixels tall, on a page a frightened
     * reader reaches only if she has already decided. The code knew: the comment beside
     * its render on /how-it-works says so, and instruments the section to find out
     * whether anybody gets there.
     *
     * "What if I pick the wrong person" is the fear that stops somebody pressing the
     * button. The answer is legally bound and true, and it now appears where the
     * question is actually being asked.
     */
    surfaces: ['/', '/enquire', '/how-it-works', '/terms', '/refer', '/partner/sheet',
      '/partner/standing'],
    review: 'on-change',
    owner: 'counsel',
  },
  {
    id: 'consent.marketing-is-free',
    text: 'Appearing in our advertising is optional for the people we refer, and '
      + 'declining changes nothing about the referrals they receive.',
    kind: 'structural',
    /*
     * The claim that would ordinarily be a policy promise, and policy promises about
     * this are worth nothing: conditioning referrals on marketing consent is a control
     * indicium, and anybody can say they do not do it. Bound instead to the role
     * boundary — the shortlist computation runs as `ccn_match`, which has no SELECT on
     * `consents` — so the sentence is checkable in the catalogue. Migration 0052.
     */
    exposure: ['Civ. Code § 1812.5095(b)', 'Civ. Code § 1812.530'],
    binding: { via: 'test', testId: 'T55.matcher-cannot-read-consent' },
    surfaces: ['/for-providers', '/partner/standing'],
    review: 'on-change',
    owner: 'counsel',
    /*
     * WITHHELD UNTIL 7 DECEMBER 2026, AND THIS IS WHAT THE MECHANISM IS FOR. The role
     * existed and provably could not read `consents`, but the console was not a member
     * of it, so the match path did not run there — and `tests/consoleRole.test.ts`
     * asserted the console was a member of no role at all. The sentence was therefore
     * true of the schema's intent and not of the running system, which is exactly the
     * gap a register keeps off a page.
     *
     * The operator was asked and allowed the membership. Migration 0054 grants it, the
     * invariant is now a subset rule with the argument written into the test, and
     * `shortlistFor` and the publish path both drop to `ccn_match` for the length of the
     * screen. So the claim renders.
     */
  },

  {
    id: 'review.request-asks-about-the-registry',
    text: 'Please write about us rather than about the caregiver or nurse themselves: '
      + 'they work for you, not for us, and we publish nothing that identifies them.',
    kind: 'structural',
    /*
     * THE REQUEST ITSELF IS A PUBLIC CLAIM, which is not obvious and is the reason this
     * is registered rather than typed into a component. It is a sentence the business
     * sends to a household about what the business does, and the sentence most review
     * requests contain — "tell us about your caregiver" — would solicit exactly what
     * I13 refuses to publish. A template in a component is edited by whoever is closest
     * to the problem; a template in the register is bound.
     *
     * Bound to the I13 trigger rather than to a test about the wording, because the
     * wording is not the guarantee. Migration 0051 refuses any testimonial body or
     * attribution containing a word within one edit distance of a referred provider's
     * first name — so a household that writes "Anthony was wonderful" anyway cannot be
     * published, whatever the request asked for. The sentence is a courtesy to the
     * household; the trigger is the control.
     *
     * The second sentence also does the § 1812.5095(b)(1) work in the household's own
     * terms: "they work for you, not for us" is the direct-contracting relationship
     * said to the person it is true of, at a moment they are thinking about it.
     */
    exposure: ['Civ. Code § 1812.5095(b)(1)', 'Civ. Code § 1812.5095(b)(6)'],
    binding: { via: 'test', testId: 'I13.reviews-name-no-provider' },
    /*
     * CHANNEL-ONLY, AND DELIBERATELY NOT ON `/partner/standing`. That page prints the
     * register to a care manager, and for a while it printed this sentence among the
     * rest — a sentence addressed to a household about its own caregiver ("they work for
     * you, not for us"), shown to a professional who is not the household and has no
     * caregiver. The register's `surfaces` list is not only about whether a claim is
     * substantiated; it is about whether the sentence means what it says where it lands.
     */
    surfaces: ['email:review-request'],
    review: 'on-change',
    owner: 'operator',
  },
  {
    id: 'privacy.no-third-party',
    text: 'Nothing on this site loads a script, an image or a frame from anybody else, '
      + 'so no other company is told that you read these pages.',
    kind: 'structural',
    /*
     * THE ONLY NEGATIVE CLAIM ON THE SITE THAT A READER CANNOT CHECK FOR THEMSELVES —
     * which is not quite true, and is the reason this one is worth binding rather than
     * merely asserting. A technical reader can open the network tab; the household
     * arranging care for a parent at four on a Friday cannot, and they are the person
     * the sentence is for.
     *
     * Bound to a test rather than to a query, because the fact is about the SHAPE of the
     * source and not about a row anywhere. `tests/noThirdParty.test.ts` in the public
     * repository sweeps every file under `app/`, `components/` and `lib/` for a script
     * element with a src, a fetch or beacon to an absolute URL, and an image or frame
     * from another origin — stated as a shape rather than as a deny-list of vendors,
     * because a deny-list is satisfied by using a vendor nobody thought to list.
     *
     * WHY THIS CLAIM EXISTS AT ALL, rather than the privacy notice simply saying it. The
     * notice is a page of statements of practice, and R21's whole argument is that a
     * statement of practice with nothing behind it is the thing that goes stale without
     * anybody noticing. The day somebody adds a tag manager "just for the launch", this
     * claim's test fails, the build stops, and the sentence cannot ship — which is the
     * only mechanism that has ever kept a privacy notice true.
     */
    exposure: ['Bus. & Prof. Code § 22575 (CalOPPA)', 'Civ. Code § 1798.100 (CCPA)'],
    binding: { via: 'test', testId: 'T70.no-third-party' },
    surfaces: ['/privacy', '/partner/standing'],
    review: 'on-change',
    owner: 'operator',
  },

  /* -------------------------------------------------------------------------------
   * statutory — a restatement of law, bound to the text it restates
   * ------------------------------------------------------------------------------- */
  {
    id: 'statutory.referral-agency',
    /*
     * THE LINT REFUSED THE FIRST DRAFT OF THIS SENTENCE, which is worth recording. It
     * read "We are not a home health agency, a licensed clinic, or an employer of the
     * people we refer" — and `ccn-lint` rejected it on I9, because that first phrase is
     * forbidden copy everywhere outside a statutory path. The rule is right and the draft
     * was wrong in two ways: naming the category invites the comparison, and the
     * § 1812.5095(h) statement is about what this business IS. So it says that, and the
     * negations that follow name conduct rather than other people's licences.
     */
    text: 'We are a nurses’ registry and referral agency. We do not provide care, '
      + 'employ the people we refer, or direct their work.',
    kind: 'statutory',
    exposure: ['Civ. Code § 1812.5095(h)', 'Civ. Code § 1812.533(b)(4)'],
    binding: {
      via: 'citation',
      statute: 'Civ. Code § 1812.5095(h)',
      /*
       * THE FILE THAT ACTUALLY CARRIES IT. This said `content/statutory/h-statement.md`,
       * a path I invented, and the build gate said so on its first run against the live
       * database: "missing or empty". The real text is
       * `content/statutory/referral-agency-line.ts`, which sets the § 1812.5095(h) line
       * and the § 1812.533(b)(2) name-and-contact element beside it, because neither is
       * optional and they are two elements rather than one.
       *
       * Which is the citation binding doing its job on itself: a claim that cites a
       * provision over a file that does not exist is exactly the drift it exists to
       * catch, and it caught the person who wrote it.
       */
      textPath: 'content/statutory/referral-agency-line.ts',
    },
    surfaces: ['*'],
    review: 'on-change',
    owner: 'counsel',
  },
];

/** One claim by id, or undefined. */
export function claim(id) {
  return CLAIMS.find((c) => c.id === id);
}

/** Every claim that may render on this route. `'*'` surfaces match every route. */
export function claimsOn(route) {
  return CLAIMS.filter(
    (c) => !c.withheldUntil && c.surfaces.some((s) => s === '*' || s === route),
  );
}

/** Registered but not rendering, with the reason. Printed by the claims script. */
export function withheldClaims() {
  return CLAIMS.filter((c) => Boolean(c.withheldUntil));
}
