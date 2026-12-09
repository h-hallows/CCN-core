# INVARIANTS

> **Correction, 31 October 2026 — there are two statutory regimes, not one.**
>
> This file treated Civil Code § 1812.5095 as governing. That is correct for **CNAs,
> HCAs and companions**. It is the **wrong chapter for nurses**: private duty nursing
> referrals fall under Civil Code Chapter 7, §§ 1812.524–1812.533, which carries
> obligations with no § 1812.5095 equivalent — an assignment log (§ 1812.529), a posted
> fee schedule with a seven-day embargo (§ 1812.527), a licence physically inspected
> (§ 1812.528), no charge of any kind to a nurse (§ 1812.530), no fee splitting with a
> physician, hospital or their agents (§ 1812.531), and a residence disclosure that must
> reach the patient **before care begins** rather than within three business days
> afterwards (§ 1812.533(b)(4)).
>
> The operating posture is the **superset**: deliver both regimes' disclosures on every
> referral. One extra document is cheaper than the question of which chapter applied.
> Migration `0004_nurses_registry` implements the Chapter 7 obligations; the invariants
> below are unchanged and still hold.

**Every rule below maps to a condition in California Civil Code § 1812.5095(b) or
Unemployment Insurance Code § 687.2.** Those nine factors are the *only* mechanism
keeping a referred provider from being treated as CCN's employee. Labor Code § 2777's
referral agency exemption does **not** apply to this business — § 2777(b)(2)(C)
expressly excludes referrals to businesses providing in-home care.

There is no second shield. **A violation of any invariant below is a release blocker,
not a cleanup item.**

Penalty exposure: $2,500 per violation under § 1812.5095(k).

**Paths are repository-qualified.** This file lives in `CCN-core`, but the three
enforcement points are spread across three repositories: `CCN-core` owns the schema, the
migrations, the domain and the lint ruleset; `CCN-Registry` is the operator console;
`CCN-external` is the public platform. Before the split these were one tree and a bare
path was unambiguous. Four of the cells below pointed at paths that no longer existed.

| # | Invariant | Source | Where it is enforced |
|---|---|---|---|
| **I1** | No training content of any kind — no modules, courses, completion tracking, required reading, competency checks or skills assessment. A voluntary orientation record covering *only* administrative procedures and the referral agreement is permitted. | (b)(4), § 687.2(d) | No `training` / `course` / `module` / `curriculum` / `competency` table or route. CI: the `ccn-lint` bin (`CCN-core: src/lint/run.mjs`, ruleset `src/lint/forbidden.mjs`) and `CCN-core: tests/invariants.test.ts`. Permitted field: `providers.orientation_on`. |
| **I2** | No work direction — no task checklists, no duty verification, no care-plan authoring, no clock-in with task attestation, no GPS verification of duties performed. | (b)(5), § 687.2(e) | No `task` / `care_plan` / `duty` / `checklist` table. `coverage_gaps` holds confirmation only, never task completion. CI banned-table test. |
| **I3** | No auto-assignment. No code path creates a `referrals` row without an explicit operator action that writes a `disclosures` row in the same transaction. **Extended to the public platform (web spec W6): a household asking about a provider produces a `shortlist_requests` row and nothing else.** | (b)(5) | `referrals.disclosure_id` is `NOT NULL REFERENCES disclosures(id)`, and `trg_disclosure_matches_referral` (`CCN-core: migrations/0028`) refuses a referral whose disclosure belongs to another case or names another provider — the foreign key alone proved only that *a* disclosure row existed, so until 0028 one row could back every referral in the table across unrelated households. Single transaction in `CCN-Registry: apps/registry/lib/domain/referral.ts`. `shortlist_requests` carries no trigger, by design (`CCN-core: migrations/0002_front_door.sql`), and its household insert policy refuses any row that is not `pending` with a null `referral_id` (`0003_rls.sql`). `CCN-external: tests/request.test.ts` walks the import graph out of `app/(client)` and fails if any reachable module writes to `referrals`, `timeline_entries` or `disclosures`. |
| **I4** | The registry cannot end a household–provider relationship. Permitted: the household ends the engagement, the provider declines, or the registry stops referring (forward-only). | (b)(9), § 687.2(i) | `ended_by` enum has no `registry` member. No `terminateProvider` mutation exists. Forward-only stop = `providers.status = 'do_not_refer'`. |
| **I5** | Rates are provider-set and always rendered as negotiable. The system never computes, suggests, caps or defaults a provider's rate. | (b)(3), § 687.2(c) | `providers.rate_hourly` has no default and is written only by provider-origin mutations. No rate suggestion code. `<Rate>` always renders the negotiable marker. |
| **I6** | The referral fee is charged to the household as a fixed percentage of job cost. Never deducted from provider earnings. The registry is never obligated to pay a provider when the household has not paid. **§ 1812.530 goes further for nurses: no registration fee of any kind, no confession of judgment, no promissory note, no wage assignment.** A migration assertion fails if any column could hold a provider-side charge. | (b)(7), (c), § 687.2(g), § 1812.530 | `cases.fee_charged_to` is `CHECK (fee_charged_to = 'household')`. No `provider_deduction` column anywhere. |
| **I7** | Satisfaction feedback about a referral may be recorded. It may **not** be routed into provider discipline, coaching, training, performance improvement or any corrective workflow. | § 687.2(e) | `referral_feedback.use_restriction` is `CHECK (= 'referral_decisions_only')`. No `performance_review` / `coaching` / `corrective_action` table. Feedback is read only by referral-decision code paths. |
| **I8** | No tools, supplies, equipment, uniforms, badges or devices issued to providers. | (b)(6), § 687.2(f) | No inventory or asset-assignment table. CI banned-table test. |
| **I9** | Forbidden strings in any operator-, provider- or client-facing copy: `independent contractor`, `self-employed`, `self employed`, `our nurses`, `our caregivers`, `our staff`, `our employees`, `home health`, `surety bond`, `bonded and insured`, `licensed and bonded`. `employee` is forbidden too, except inside the statutory texts, which cannot state what the registry is *not* without the word. Providers are **referred providers**. | (g), (i)–(j), HSC § 1726(c) | `ccn-lint` over each app's `app/`, `components/`, `content/`. Fails the build. Ruleset: `CCN-core: src/lint/forbidden.mjs`. |
| **I10** | Needs profiles are recorded as stated by the household. The system never generates, suggests or templates clinical content. | (b)(5) + HHA licensure | `cases.needs_authored_by` is `CHECK (= 'household')`. No generation endpoint. Free-text input only, no templates. |
| **I11** | A Chapter 7 referral cannot be made without an ordering physician on the household record — **by the referred provider's type as well as the care type**. An RN referred for overnight newborn care is inside Chapter 7; keying on the care type alone exempted every nurse referred for care nobody calls skilled. | § 1812.524(a), (c) | Two gates. `trg_physician_skilled` on `cases` fires at a status transition, where no provider has been chosen, so it reads the care type and nothing else — deliberately, and pinned by a test. `trg_physician_for_referral` (`CCN-core: migrations/0029`) fires on the referral, where the nurse is named, which is also where § 1812.524 bites. One predicate, `chapter_7_applies(provider_type, care_type)` in SQL and `chapter7Applies()` in `src/domain/care.ts`, with a test that asks both over every combination of the two enums. |
| **I12** | A provider with any required credential missing or expired is excluded from every shortlist. No override exists, for any role — **including the provider's own**. | Diligence | **Enforced at the database since `CCN-core: migrations/0030`.** `trg_bench_eligible` on `published_shortlist_items` refuses an insert or update whose provider is inactive, marked `do_not_refer`, deleted, in the household's `blocked_provider_ids`, or missing or expired on any credential required for their type. Before 0030 this invariant had no trigger at all: `providers.status = 'do_not_refer'` was read by no SQL anywhere in the schema, `blocked_provider_ids` only in TypeScript, and the one backstop — `appears_available` on `v_shortlist_items_client` — was expired-only and advisory, so `SELECT *` carried it past any query that did not test it. **`CCN-core: migrations/0064` closed the other half of this, which is that 0030's gate fires only at the moment of publication.** There is no trigger on `providers`, `credentials` or `households`, so every precondition the gate checked could be revoked the statement afterwards: soft-delete a required credential or append to `blocked_provider_ids` on Tuesday, and on Wednesday the household's own insert on `shortlist_requests` succeeded, because 0013's policy tests bench MEMBERSHIP rather than eligibility. `appears_available` read `NOT EXISTS (… deleted_at IS NULL AND expires_on < today)`, which is TRUE for a withdrawn credential and for one never filed, and it never looked at `blocked_provider_ids` at all. All three surfaces now answer one predicate, `provider_referral_refusal(provider, shortlist)` — the trigger raises it, the view reports it, the policy refuses on it — and it is `SECURITY DEFINER` because `lapsed_required_credentials()` is invoker-rights and would read zero credential rows under a household claim, answering "eligible" to the most restricted caller. The check sits in the policy rather than a trigger because 0002 forbids a trigger on `shortlist_requests` by name. The § 3.3 matrix exists twice, as `REQUIRED`/`requiredFor()` and as `required_credentials(provider_type, boolean)`, with a test that calls both over every provider type and both values of `transports`. One implementation of the decision, in `CCN-core: src/domain/match.ts` and `src/domain/credentials.ts`, never in the UI. Re-checked at render on the public platform, because a shortlist published Monday can hold a provider whose clearance lapses Tuesday: `CCN-external: lib/portal.ts`. An ineligible provider must not reach the client, and the reason must not reach them either. A provider has **no INSERT on `credentials`**: uploads land in `credential_submissions`, which nothing computes eligibility from, and an operator creates the verified row (`CCN-core: migrations/0008_credential_submissions.sql`). |

### I12 — the hole that was there, and what it teaches

Until migration 0008, `credentials_provider_insert` (migration 0003) let a provider
insert their own credential row. `eligibility()` counts the **presence** of a row of the
required type as that requirement being satisfied. Together, those meant a provider
could insert their own Live Scan — the background check — with
`verified_by = 'me', verification_source = 'I checked it myself'`, and move from
ineligible to eligible. That is onto a household's shortlist, with no check having
happened. Demonstrated against the seed before the fix; denied by the policy after it.

Nothing had exploited it because nothing provider-facing had been built. W8 was the
milestone that would have shipped it.

Two things let it survive review, and both are worth remembering:

1. **A test asserted it.** `tests/rls.test.ts` had
   `it('provider role: INSERT INTO credentials for themselves succeeds')`, inside a
   describe block named *"a provider uploads, the operator verifies"*. The intent in
   the title was right and the assertion was its inverse. A green suite said the rule
   held.
2. **A NOT NULL disguised it.** `verified_on`, `verified_by` and `verification_source`
   are NOT NULL with no defaults, so a naive insert fails. That looks like a control
   and is not one — a deliberate insert simply supplies them.

The lesson for this file: an invariant is only as good as the assertion that is
actually written, and "the obvious statement fails" is not the same as "the action is
refused".

## I13 — now enforced, not a note

**Never advertise the surety bond or any licensure** in public-facing copy
(§ 1812.5095(i)–(j)). This was a Phase 2 note while there was no public surface; it is
now part of the I9 ruleset, because the front door is being built and the lint has to be
in place before the first marketing page is written, not after.

Two of those terms are about licensure rather than employment:

- **`home health`** implies a Home Health Agency licence. A registry is exempt from that
  licensure under HSC § 1726(c) and 22 CCR § 74600(b) *precisely because it is not one*.
  Describing itself in those words forfeits the exemption it relies on.
- **the bond and licence terms** are barred from advertising outright by
  § 1812.5095(i)–(j).

## I18 — a public review attaches to the registry, never to a nurse

**No publicly rendered review may name, identify or be attributable to an individual
provider, and no provider's record may aggregate public review data.**

§ 1812.5095(b)(1) and (b)(6). A public review naming a nurse is the registry publishing
an account of her work as its own service quality — which is employment and supervision
read back from the outside, and a nine-factor analysis reads it that way whatever the
contract says.

It also **defeats I7 through a side door**, and that is the part worth stating. I7 keeps
satisfaction feedback out of provider discipline on the internal path: `referral_feedback`
is immutable, carries `use_restriction = 'referral_decisions_only'`, and has no aggregate
anywhere. A five-star page saying "Anthony was wonderful" is the same information on the
public path, where it becomes a rating whether or not anybody built one. Without I18, I7
holds in the console and falls over on the website.

The live WordPress property publishes a named caregiver. That is the case this invariant
is written from.

**Enforced in the schema, migration 0051.** `testimonials` has no column that could point
at a provider — absent rather than nullable, because a nullable column is a column
somebody fills in and an aggregate is one `GROUP BY` away — and
`trg_review_names_no_provider` refuses a body or an attribution containing a word within
one edit of a referred provider's first name. `within_one_edit` is hand-rolled rather than
`fuzzystrmatch`, which the embedded test engine does not have: an invariant that behaves
differently in test and in production is not one.

The rule is **deliberately conservative**. It ignores words shorter than four characters,
because short names collide with ordinary English within one edit — "Ann" and "and", "Ida"
and "idea" — and a gate that refuses a review for containing "and" is a gate somebody
turns off. What it therefore misses, "the lady who comes on Tuesdays", no database can
catch; the gate for that is a person, and this invariant is what tells them to look.

**On the number.** Work order 04 calls this I13. That number has been in use here since
the surety-bond rule was folded into I9, so this is I18, and the mapping is recorded
rather than left for somebody to rediscover by finding two I13s.

**Why `testimonials` rather than a new `reviews` table.** The work order specifies a new
table with `subject` constant `'registry'` and no `provider_id`. This schema already had
it under another name: `testimonials` (migration 0002) is household-scoped, carries a
consent id, and has never had a provider column — its own comment said "never attributed
to a named provider". A second public-praise table would have meant one invariant across
two tables and the next person publishing a review picking whichever they found first.

## I14 — a document is evidence

Migration 0015. The § 1812.5095 file has to be able to produce what it refers to: a
provider's signed agreement, the paper a credential was verified against, the written
statement a household was sent. Three rules hold that together, and all three are in the
database rather than in the application:

1. **The row cannot lie about the bytes.** `sha256_hex` and `byte_size` are checked
   against the bytes themselves by a CHECK constraint, so the digest can be quoted as
   evidence rather than as something an application asserted.
2. **Append-only.** No UPDATE, no DELETE. If a document is wrong, the right answer is to
   file the correct one and keep both, because "what was on file in March" is a question
   someone may ask years later.
3. **One exception, and it is deliberate.** Redaction drops the bytes and keeps the row,
   the digest, who filed it and why it went. It exists because append-only has a worse
   failure mode than losing history: file one household's paperwork against another and
   you cannot un-leak it.

`visible_to_subject` defaults to false and the subject may never set it. It governs what
the registry shares back, so letting the uploader choose it would make the subject the
author of their own permissions — and I12 keeps the diligence record away from both the
household and the provider.

Retention is unbounded on purpose. COUNSEL.md question 4 is open, and deleting evidence
is the irreversible mistake.

## I15 — append-only includes TRUNCATE

Twelve tables are append-only: `timeline_entries`, `referrals`, `disclosures`,
`credential_events`, `audit_log`, `metric_events`, `assignment_log`,
`referral_feedback`, `documents`, `rate_ranges`, `advertising_log`, `fee_schedules`.

Until migration `0031` every one of their guards was `FOR EACH ROW`, and TRUNCATE fires
no row-level trigger — it unlinks the heap rather than deleting rows. So the single
statement that removes every row was the single statement nothing refused.
`BEGIN; TRUNCATE audit_log;` removed 928 rows and raised nothing. The tables reached
include the § 1812.529 register and the audit log, on a screen that tells the operator
"nothing here is deleted, and nothing can be".

`BEFORE TRUNCATE ... FOR EACH STATEMENT` is the only form that catches it. The rule, not
the list: **a table whose row-level DELETE is refused must refuse TRUNCATE**, and
`tests/invariants.test.ts` reads the catalogue for every table with a row-level BEFORE
DELETE trigger and fails if any of them lacks a statement-level guard. `fee_schedules`
is why that is a rule rather than a list — it was missing from the first draft of 0031,
because its guard is named `fee_schedule_guard` and the list had been built by grepping
for `deny_mutation`.

What this does not claim: an owner can still `ALTER TABLE ... DISABLE TRIGGER` or drop
the table, and `truncateAll` in `src/testing/db.ts` does exactly that to reset a test
database. These guards are not a defence against the database owner and never were. They
are a defence against the ordinary mistake — the migration written in a hurry, the
cleanup script, the `TRUNCATE ... CASCADE` aimed at something else — and TRUNCATE was
the largest hole left in that.

## I17 — a note knows who wrote it, and the door code travels with live work

Two columns that meant one thing and were read as another.

**`timeline_entries.provider_id` is who the entry is ABOUT.** `timeline_provider_select_own`
(migration 0011) read it as who WROTE it — its own comment three lines above says "a
provider reads their own notes" — so a provider could read every operator entry carrying
their id, including the `type = 'disclosure'` bodies that name the household's
decision-maker and what the registry told them. The seed writes one for every referral.
Migration 0033 adds `authored_by_role` and `authored_by_id`, set server-side from the
session claim and never from the payload, and keys the policy on those. It also forces
`at := now()` for every role but the operator — 0001 said "server-set, never
client-supplied" and nothing enforced it, so a provider could date an entry whenever they
liked and append-only then made it permanent — and refuses an `author` of 'operator',
'intake', 'seed', 'test', 'system' or 'registry' from a provider, because that field
reaches the console's screens and reads as the registry speaking.

**`cases.household_profile` holds door codes.** The seed's own rows read "Gate code at the
Comstock gate" and "His wife passed in March and he does not want to talk about it". A
provider who declined the referral, or whose engagement ended a year ago, kept read access
to it permanently, and EXT selected it for every referral a provider had ever had.

Row-level security cannot fix that, which is why migration 0034 does not try: the provider
legitimately needs the row — `/pro/engagements` lists their whole history — and the
household and the provider are the same Postgres role, `ccn_app`, differing only by their
claim, so column privileges cannot tell them apart either. Instead `SELECT` on the column
is revoked from `ccn_app` and `household_profile_for(case_id)` is the only path: the
household that wrote it, a provider **engaged** on a case that has **not ended**, and the
operator.

Note that a column `REVOKE` does not override a table-level `GRANT`. 0003 grants
`SELECT ON ALL TABLES` to `ccn_app`, so 0034 has to revoke the table privilege and grant
the columns back one at a time, generated from the catalogue. Any later migration that
re-runs a table-wide grant on `cases` silently re-opens it; `tests/rls.test.ts` asserts
both that the column has no grant and that every other column still does.

## I16 — row-level security does not apply to the role either application connects as

**This is a finding, not a guarantee.** It is written here because it changes how every
row of the table above should be read.

Both applications connect as `postgres`. On the embedded PGlite that role is a superuser;
on the deployed Supabase database it is `rolsuper = false, rolbypassrls = true`. Either
exemption means **no policy on any table applies to that connection**, FORCEd or not,
claim or no claim. So `FORCE ROW LEVEL SECURITY` on all forty tables, the four-role
matrix in migration 0003, `is_operator()`, `current_household()` — the entire § 4
apparatus — does not constrain the console's connection, and did not constrain the public
site's intake writes until migration 0032.

The one thing that makes any of it bite is `SET LOCAL ROLE ccn_app`, which drops to a role
with neither exemption. That is why `tests/rls.test.ts` means anything, and it is the only
reason. `tests/rls.test.ts` now asserts that `ccn_app` is not exempt, enumerates every
role that is, and records that the application's own connection is one of them — so the
day that stops being true, the test that says so goes red and is replaced by its opposite.

What is actually protected today:

| Path | Protected by policy? |
|---|---|
| EXT portal reads and writes (`asPortalUser`) | **Yes.** Drops to `ccn_app`. |
| EXT intake writes (`withRole(..., 'ccn_app', null, …)`, migration 0032) | **Yes.** |
| EXT rate limiter and operator notifications | No. Deliberate; see their call sites. |
| REG, everywhere | **Yes**, since 4 December 2026. `consoleDb()` drops to `ccn_console` (migration 0040) with the operator claim, at all 113 call sites. |
| REG's connection itself | **Partly**, since 6 December 2026. `DATABASE_URL` names `ccn_console` (migration 0045), so the GRANTs apply to every statement, including one that forgot its wrapper. The policies do not, since the claim is self-assertable. |
| EXT's connection itself | No. Still the owner — two named blockers, below. |

The fix is an application role that does not bypass. `ccn_app` cannot be it — the console
writes to tables it has no GRANT on, `sessions` among them, and this file forbids adding
`DELETE` grants to it, because it is the role the public front door runs as. So it takes a
third role between the two.

**That role now exists: `ccn_console`, migration 0040.** No superuser, no `BYPASSRLS`,
NOLOGIN, `SELECT/INSERT/UPDATE` on every table, `DELETE` on `sessions` alone — the
console's only three deletes, two in `apps/registry/lib/auth.ts` and one in
`lib/domain/portalAccess.ts` — and no `TRUNCATE` anywhere, which matters because
migration 0031 exists for truncate being a deletion the DELETE triggers never see.
`withRole(handle, 'ccn_console', operatorClaims(), …)` sets the claim and drops the role
together, so the operator policies decide the rows and the GRANTs decide the tables.
`CCN-core: tests/consoleRole.test.ts` is its specification: it proves the role reads
normally with the operator claim, reads **nothing** without it, and is refused a `DELETE`
on `disclosures` — each sabotage-verified, and the no-claim case is the one that proves
the policies bite, since the same statement on the owner's connection returns rows.

A note on NEXT.md, which proposed `GRANT DELETE ON TABLE sessions TO ccn_app` instead.
That contradicts this file. This file is the senior document and the contradiction is
recorded in both rather than resolved in whichever direction a later reader opens first:
a DELETE granted to `ccn_app` is a DELETE reachable from the public platform's
unauthenticated intake path, which is a different blast radius from the same statement in
the console.

**The call sites are converted, 4 December 2026.** `CCN-Registry: lib/consoleDb.ts`
wraps the handle rather than the 113 call sites: `consoleDb()` reads the same as `getDb()`
and cannot be used without dropping to `ccn_console` and setting the operator claim. So
the policy matrix now applies to the console, and the § 4 table above says **Yes** for the
first time.

Three files may still hold the owner's handle, each named in
`CCN-Registry: tests/consoleHandle.test.ts` with its reason, and the rule is a sweep so
the next query function written cannot quietly reach for `getDb()` because the file above
it does. `lib/auth.ts` is the interesting one: it decides WHETHER the caller is an
operator, by reading `sessions` and `users`, and asking the database that while asserting
the operator claim would be circular — the claim is what the answer is supposed to
justify, and `operator_all` is `USING (is_operator())`, so a claim-bearing connection is
shown every session in the table.

**That read is no longer on the owner's handle either, as of migration 0042.** It drops to
`ccn_console` with NO claim, and two SELECT policies — operator sessions, operator users —
show it exactly the rows it is entitled to. A household's session is not refused by the
lookup; it is not there, and deleting the lookup's own `audience` and `role` predicates
would not change what comes back. Verified on the deployed database with its real session
rows: the operator's session resolves under the claimless role and a household's is
invisible to the same two queries while the owner still sees it, so the difference is the
policy choosing rather than the query failing. `lib/auth.ts` keeps the raw handle only in
order to call `withRole` with no claim, and for the token exchange and the sign-out
delete.

Naming a role in a policy is new in this schema and deliberate: every policy in 0003 is
keyed on a claim, which is right for four audiences sharing one role. 0042's are a
different statement — "this Postgres role may see these rows without claiming anything" —
and were justified here partly by `ccn_console` being NOLOGIN and reachable only by the
console dropping into it. **Migration 0045 gives it a login, so that half of the
justification is gone**, and what is left has to be said accurately rather than inherited:
a custom GUC is settable by any role, so `request.jwt.claims` is not a boundary against
whoever holds the connection string — they can assert the operator claim in one statement.
It is a boundary against a CODE PATH that does not set it, which is exactly what
`lib/auth.ts` needs. `tests/consoleRole.test.ts` asserts both halves: the role talks its
way past the policies with a claim it set itself, and is still refused the `DELETE` and
the `CREATE` it was never granted. The GRANT layer is what the login buys; the policy layer
is not. Sabotage found that one of the two policies was deciding nothing on its own,
because every lookup joins `users`: the session policy matters for `sessions` read alone,
which no code does today and which is the obvious way a future lookup would be written.
It has its own test for that reason.

**And the claim was never the lever people thought it was.** Converting the call sites
turned up that core's `connect()` sets `request.jwt.claims` to the operator claim as a
libpq STARTUP OPTION, permanent for the life of the connection. So the connection has
been asserting `ccn_role: operator` all along — on PGlite, where the GUCs are set with
`exec`.

**On the deployment it never arrived at all, which is worse and was measured rather than
assumed.** Asked the deployed database what it received, as the owner, on both ports, with
the options present and absent:

| | `request.jwt.claims` | `app.operator_id` | `households` |
|---|---|---|---|
| 6543 pooler, options sent | NULL | NULL | 2 rows |
| 6543 pooler, no options | NULL | NULL | 2 rows |
| 5432 session, options sent | NULL | NULL | 2 rows |
| 5432 session, no options | NULL | NULL | 2 rows |

`node-postgres` does send them (`pg/lib/connection-parameters.js:151` puts `options` in the
startup packet). Supabase's connection strings point at Supavisor on both ports, and
Supavisor does not pass `options` through. So `is_operator()` has been FALSE on every
statement this deployment has ever run, and `rolbypassrls` alone is the reason any of it
worked. The matrix was inert twice over — exempt by the role, and keyed on a claim that
was never set — and either alone would have been enough.

That cost nothing while the owner connected and would have been fatal the moment
`DATABASE_URL` named `ccn_console`: every statement outside `withRole` meets
`operator_all FOR ALL USING (is_operator())` with no claim and returns zero rows, with no
error and no log line. Measured as `ccn_console` before the fix: `households` 0 rows,
`_migrations` 0 rows — which is `/api/health` and `consumeMagicLink` both going quiet.
(`auth_tokens` is the table the token exchange reads. An earlier draft of this
paragraph said `operator_links`, which exists nowhere in any of the three
repositories; the conclusion is unchanged and in fact firmer, since `auth_tokens`
carries `operator_all` and nothing else, so a claimless role can neither read nor
update it.)
Two database-side fixes were tried and both were refused:

```
ALTER ROLE ccn_console WITH LOGIN NOSUPERUSER NOBYPASSRLS …
  -> permission denied to alter role          (mentioning SUPERUSER needs SUPERUSER)
ALTER ROLE ccn_console SET "request.jwt.claims" = '{"ccn_role":"operator"}'
  -> permission denied to set parameter "request.jwt.claims"
```

The second is the instructive one: `request.jwt.claims` is a **placeholder** GUC —
Postgres knows no privileges for a parameter no extension has defined — so only a
superuser may set one as a role default, and Supabase's `postgres` is not one. There is
therefore no way to make a claim arrive with the connection on this host.

**So the rule is that every statement carries its own claim**, which is what `withRole`
already is. `consoleDb()` does it at 113 call sites; the three files on
`tests/consoleHandle.test.ts`' allow-list now do it too, each for its own reason. Nothing
in the console depends on an ambient claim, and `tests/consoleRole.test.ts` asserts the
consequence that makes forgetting safe: this role reads **nothing** on a connection that
asserts nothing, so a missed wrapper is a blank screen rather than an open door.

`client.ts` still sets the startup options. They are dead weight on the deployment and
load-bearing on PGlite, where triggers that read `is_operator()` are exercised, so they
stay until that is untangled deliberately rather than as a side effect of this.

**The same measurement settles where a statement timeout belongs**, which is the reason
to keep this table rather than merely the conclusion drawn from it. `pg` will put
`statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` in the
startup packet too (`pg/lib/client.js:558`), beside `options`, and the pooler treats them
the same way. Measured 6 December 2026 on the 5432 session string, asking for 12345 ms:

| asked for | arrived |
|---|---|
| `statement_timeout: 12345` (startup) | `2min` — Supabase's own default |
| `lock_timeout=7777` (through `options`) | `0` |
| `SET LOCAL statement_timeout = '4321ms'` | `4321ms` |

So a timeout stated in the pool configuration is a comment, and `withRole` sets it with
`set_config('statement_timeout', …, true)` inside the transaction, where it lands. Every
console statement goes through `withRole`, which is what makes that sufficient rather
than merely true. `tests/poolLimits.test.ts` asserts it behaviourally — the callback
reads `pg_settings` and sees the ceiling — because an assertion that the right option was
passed to a constructor would be an assertion about a value the server never saw.

**The backstop is in, 6 December 2026.** `DATABASE_URL` names `ccn_console`, so the
connection the applications open is the constrained one and a call site that forgets
`consoleDb()` is refused by the GRANTs instead of silently running as the owner. Migration
0045 grants the login and re-asserts, in the same statement, every attribute the role must
not have; `CCN-Registry: scripts/mint-console-password.mjs` sets the password out of band
and proves the credential it produced is narrower before writing it anywhere — it connects
as the role, reads `households` and `_migrations`, and is refused `DELETE` on
`disclosures`.

Be precise about what that buys, because the loose version of this sentence is how I16
came to exist. It buys the **GRANT** layer on every statement, wrapper or no wrapper: no
`DELETE` outside `sessions`, no `TRUNCATE` anywhere, no `CREATE` in the schema, and no DDL
— which is also why `DIRECT_URL` stays the owner, since migrations are DDL. It does **not**
buy the policy layer against anybody holding the connection string, who can set the claim
themselves. And it does not make `consoleDb()` optional: the wrapper is what sets the claim
and drops the role deliberately, and `tests/consoleHandle.test.ts` is still the rule.

**The public platform cannot have the same backstop yet, and the reasons are specific
rather than a matter of effort.** `ccn_console` would break EXT in two places. Its portal
and intake paths do `SET LOCAL ROLE ccn_app` (`CCN-external: lib/portalDb.ts`,
`lib/intake.ts`), and `ccn_console` is a member of no role — the empty set that stops it
reaching the owner stops it reaching `ccn_app` as well, and a role cannot `SET ROLE` to a
role it is not a member of. And `CCN-external: lib/rateLimit.ts` deletes from
`rate_limit_hits`, where `ccn_console` has `DELETE` on `sessions` alone.

So EXT needs either `GRANT ccn_app TO ccn_console` plus that one DELETE, or a fourth role
of its own. The membership is harmless in privilege terms — `ccn_app`'s grants are a
subset of `ccn_console`'s, and `ccn_app` is exempt from nothing — but it makes
`tests/consoleRole.test.ts`' empty-set assertion red on purpose, which is where the
argument belongs. Writing it down here is not the same as having done it.

## Rules for contributors

1. Read this file before opening a PR. The PR template asks you to confirm each invariant.
2. `CCN-core: tests/invariants.test.ts` is a CI gate, and so is
   `CCN-external: tests/request.test.ts`. Do not weaken either, skip them, or add an
   override path "just for admins". These tests are what keep a future contributor from
   quietly dismantling the legal position.

   One of them says so in its own comments: the W6 gate asserts that nothing reachable
   from `app/(client)` so much as names the referral table. W7 relaxes exactly one half
   of that, for the feedback screen, which reads a single referral belonging to the
   household. Relaxing it is a deliberate decision, not a test to loosen when it goes
   red.
3. If a product requirement appears to need an invariant relaxed, that is a question for
   counsel, not a code review discussion. See `COUNSEL.md`.

## The design rule that keeps the coverage surface safe

The system records **the pattern the household asked for** and **the availability the
provider stated**, and notes where they fail to meet. It never generates an assignment,
allocates a shift, or produces a roster.

*Not legal advice.*
