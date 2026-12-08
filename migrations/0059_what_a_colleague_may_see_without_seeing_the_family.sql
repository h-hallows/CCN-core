-- The partner surface a geriatric care manager would respect — T59.
--
-- Two things, and they are the same decision from two sides: what a referring
-- professional may TELL us about their own relationship with a family, and what they may
-- SEE of the registry without seeing the family.
--
-- WHAT THIS DELIBERATELY DOES NOT ADD, again, because T59 is the task where somebody
-- would: no compensation, no commission, no tier, no column that could hold one. The
-- reasoning in 0012 was about discharge planners and physicians. It is STRONGER here. A
-- care manager engaged by a family is plausibly the patient's agent, and § 1812.531 bars
-- dividing fees with "any physician, surgeon, nurse, hospital, patient, or their agents
-- or employees" with no materiality element in it — so the better this channel works,
-- the more certain it is that nothing may ever flow through it. COUNSEL.md in
-- ccn-registry carries the question as blocking (T60).

-- ---------------------------------------------------------------------------
-- The continuity relationship, as a vocabulary rather than free text.
--
-- `inquiries.referrer` is jsonb and nothing constrained its contents, which is the
-- ordinary cost of a jsonb column: the form posts a string, a later form posts a
-- slightly different string, and the console has two values meaning one thing. A CHECK
-- is cheap here because the key is absent from every existing row, so this constraint
-- is added VALID rather than NOT VALID — there is no backlog to validate against.
--
-- MUST AGREE WITH `CONTINUITY_ROLES` in src/domain/continuity.ts;
-- tests/continuity.test.ts reads the constraint's own definition out of the catalogue
-- and fails if the two lists differ by one entry, the same way `required_credentials()`
-- is held to `REQUIRED`.
-- ---------------------------------------------------------------------------

ALTER TABLE inquiries
  ADD CONSTRAINT referrer_continuity_is_in_the_vocabulary CHECK (
    NOT (referrer ? 'continuity')
    OR referrer ->> 'continuity' IN (
      'ongoing_engagement',
      'through_placement',
      'handover_at_discharge',
      'single_referral',
      'not_settled'
    )
  );

COMMENT ON CONSTRAINT referrer_continuity_is_in_the_vocabulary ON inquiries IS
  'T59. The referring professional''s continuing relationship with the family. A fact '
  'they state about themselves, never an authority claim: what a partner may read is '
  'decided by household_shares_outcome_with_partner(), which does not consult this.';

-- ---------------------------------------------------------------------------
-- What a colleague may see of the roster.
--
-- A care manager deciding whether to send us a Tuesday-morning Parkinson's case wants
-- one thing before they commit their own reputation to it: is there anybody. Not a
-- roster, not a name, not a rate — depth, by area and by licence level.
--
-- WHY COUNTS AND NOT PEOPLE. A list of individuals handed to a professional outside the
-- referral is three problems. It is the registry's working record, which I12 and 0007
-- say is not the subject's to read — and a provider has consented to being shown to a
-- HOUSEHOLD on a bench, not to a third party. It invites going around the referral,
-- which is the registry's entire consideration. And it would put a named caregiver's
-- availability in the hands of somebody with no agreement with us. A count answers the
-- question actually being asked and leaks nobody.
--
-- NO RATE, IN ANY FORM. Not a figure, not an average, not a band. I5 is that the rate is
-- the provider's and is negotiated with the household, and an average in a professional's
-- hand is an expectation set by the registry — which is the thing I5 exists to prevent.
-- `rate_ranges` is the published-ranges surface and it is public; it is not this
-- function's business. tests/continuity.test.ts asserts this function returns no numeric
-- column other than a head count.
--
-- WHAT "AVAILABLE" MEANS HERE, said in the function and again in the copy that renders
-- it: on the roster, active, and with every required credential current today. It is NOT
-- a statement that any of these people is free this week. Nobody's calendar is in this
-- schema, and a function that implied one would be publishing a promise.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION partner_availability()
  RETURNS TABLE (
    area text,
    provider_type text,
    people integer
  )
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT a AS area,
           p.type::text AS provider_type,
           count(*)::integer AS people
      FROM providers p,
           unnest(p.areas) AS a
     WHERE current_role_name() = 'partner'
       AND current_partner() IS NOT NULL
       AND p.deleted_at IS NULL
       -- The column 0030 found nothing in this schema reading. 'do_not_refer' and
       -- 'paused' are both not-active, and neither belongs in a depth figure.
       AND p.status = 'active'
       -- I12, through the same function the bench trigger uses. A lapsed clearance is
       -- not depth; it is a person we may not put in front of anybody.
       AND lapsed_required_credentials(p.id) = ARRAY[]::credential_type[]
     GROUP BY a, p.type
     ORDER BY a, p.type;
  $$;

COMMENT ON FUNCTION partner_availability() IS
  'T59. Head counts of referable providers by area and licence level, for a signed-in '
  'referral partner. No names, no rates, no calendars — depth only, and I12-filtered '
  'through lapsed_required_credentials() so a lapsed clearance is not counted as depth.';
