-- `providers.rate_hourly` had no bound anywhere but a zod schema three call sites away.
--
-- The column is `numeric(6,2)` with no CHECK. The `> 0, <= 1000` bound exists only in
-- `REG app/(app)/actions.ts`, in three separate zod schemas, and
-- `lib/queries/providerEdits.ts` — the module those actions call, and the only place
-- that writes the column — applies none of it. A caller reaching that module directly
-- writes a negative rate, and a negative hourly rate is not a number any provider
-- stated.
--
-- I5 is the reason this is worth a constraint rather than a note. The figure is the
-- provider's own and nothing in this system computes, suggests, caps or defaults it
-- (§ 1812.5095(b)(3)) — so the ONLY thing that makes a stored rate meaningful is that a
-- person said it. A value no person could have said is not a weaker version of that; it
-- is a different kind of record.
--
-- The upper bound is a typo guard and is honest about being one. A thousand dollars an
-- hour is not a rate this registry expects to see, and a four-figure number in that
-- field is far more likely a rate entered in cents or a year mistyped into a currency
-- box. It is deliberately generous: a ceiling that refused a real rate would be this
-- system capping a provider's figure, which is the one thing I5 forbids.
--
-- NOT VALID, for the reason the others are: the rows already there are the drift, and
-- `v_unvalidated_constraint_violations` (0037) reports any that fail it. There are none
-- today; the constraint is about what may be written from here on.

-- `rate_hourly IS NULL OR` is REDUNDANT and written anyway. A CHECK passes a row whose
-- expression evaluates to NULL, so `rate_hourly > 0` already permits no stated rate —
-- a sabotage removing the clause left every test green, which is the correct answer and
-- not an obvious one.
--
-- It stays because "no rate stated" is a real and common answer here, not an edge case:
-- the console's own copy says "Leave it empty if they would rather talk about it", and
-- I5 means a constraint that required a figure would be this system requiring one, which
-- is a short step from suggesting one. A reader of this constraint should not have to
-- know Postgres's NULL semantics to be sure of that.
ALTER TABLE providers
  ADD CONSTRAINT providers_stated_rate_is_sayable
    CHECK (rate_hourly IS NULL OR (rate_hourly > 0 AND rate_hourly <= 1000)) NOT VALID;

COMMENT ON COLUMN providers.rate_hourly IS
  'The provider''s own stated rate. I5 and § 1812.5095(b)(3): nothing in this system '
  'computes, suggests, caps or defaults it. The CHECK is not a cap — it refuses values '
  'no person could have stated, and its ceiling is deliberately far above any real '
  'rate so that it never becomes one.';
