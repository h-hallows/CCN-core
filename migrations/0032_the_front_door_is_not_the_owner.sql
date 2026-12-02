-- The one path a stranger can reach runs as the table owner.
--
-- `recordInquiry`, `recordApplication` and `recordPartnerReferral` in EXT use the raw
-- `getDb()` handle. Every portal path in that application drops to `ccn_app` through
-- `asPortalUser`, and these three — the three an unauthenticated person on the public
-- internet reaches — do not. So the least trusted caller in the system runs with the
-- most privilege in it.
--
-- They could not do otherwise until now, because there was no policy to run under.
-- `inquiries` and `provider_applications` carry `operator_all USING (is_operator())`
-- and, since 0014, an insert policy for a signed-in partner. Nothing permitted an
-- anonymous insert, so dropping the role would have refused the enquiry.
--
-- A CLAIMLESS CALLER IS THE PUBLIC FRONT DOOR, which is the reading these policies take.
-- `current_role_name()` returns NULL when no claim is set, and that is precisely the
-- state of somebody who has not signed in to anything: not a household, not a provider,
-- not a partner, not an operator. No new member of `user_role` is needed and none should
-- be added — an 'anon' role would be a thing to grant, and this is the absence of one.
--
-- WHAT THESE POLICIES REFUSE, which is the whole point of having them:
--
--   * `household_id` must be NULL. The front door cannot attach a submission to a
--     household; converting an enquiry is a judgment an operator makes.
--   * `handled_at` and `handled_by` must be NULL. A forged `handled_at` takes the
--     enquiry out of `inquiries_unhandled` — the operator's queue — so a submission
--     could arrive pre-dismissed and never be seen. 0014 found that exact hole in the
--     partner policy.
--   * `partner_id` must be NULL. Attribution decides who may later read the outcome, and
--     an anonymous caller naming a partner would be claiming another organisation's
--     referrals. The signed-in partner path (0014) is the only one that may set it.
--   * Nothing is granted SELECT. A caller who cannot read the table cannot confirm
--     whether an address or a phone number is already in it, which is what an insert
--     policy without a select policy is for. The applications generate the reference id
--     themselves rather than asking for it back.
--
-- `rate_limit_hits` and `operator_notifications` are deliberately NOT given public
-- policies. The limiter has to count rows it cannot be allowed to read individually, and
-- a notification queue an untrusted caller can read is a map of the registry's work — so
-- both stay on the owner's handle, with the reasoning written at their call sites.

CREATE POLICY inquiries_public_insert ON inquiries
  FOR INSERT WITH CHECK (
    current_role_name() IS NULL
    AND partner_id IS NULL
    AND household_id IS NULL
    AND handled_at IS NULL
    AND handled_by IS NULL
  );

COMMENT ON POLICY inquiries_public_insert ON inquiries IS
  'The public enquiry form. A claimless caller is somebody who has signed in to '
  'nothing; they may add a row and read none, and may not attach it to a household, '
  'attribute it to a partner, or mark it handled.';

CREATE POLICY provider_applications_public_insert ON provider_applications
  FOR INSERT WITH CHECK (
    current_role_name() IS NULL
    -- The same shape. An application arrives unhandled and unonboarded, and an
    -- applicant who could set `provider_id` would be adding themselves to the roster.
    AND provider_id IS NULL
    AND handled_at IS NULL
    AND handled_by IS NULL
  );

COMMENT ON POLICY provider_applications_public_insert ON provider_applications IS
  'The public application form. Insert only, no select, and the review fields must be '
  'empty: an applicant who could set them would be deciding their own outcome.';
