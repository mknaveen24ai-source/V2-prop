-- ONE-STEP ONLY: the platform sells a single evaluation model, so the database stops representing
-- the retired Two-Step and Three-Step shapes. Forward-only; applied migrations are untouched.
--
-- Fail closed. This is a development database (no installs to preserve), so nothing is rewritten
-- to make a populated database fit: any challenge or coupon restriction that still names another
-- type aborts the migration, and every catalog row removed below is protected by a
-- NO ACTION foreign key, so a row that anything references also aborts it.
--
--   1. Refuse to continue while any stored challenge or coupon type restriction is not ONE_STEP
--      (a coupon restricted only to a retired type would silently become unrestricted if its
--      restriction row were dropped).
--   2. Delete every catalog row that is not the PROP_VENTURAS_ONE_STEP model or one of its
--      products, rule versions and phase rules.
--   3. Delete the retired CHALLENGE_2S / CHALLENGE_3S public-number counters.
--   4. Tighten challenge_type to ONE_STEP on challenge_models, challenge_products, challenges
--      and coupon_challenge_types (plain validated CHECKs, same constraint names).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.challenges WHERE challenge_type <> 'ONE_STEP') THEN
    RAISE EXCEPTION 'ONE_STEP_ONLY_CHALLENGES_PRESENT' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.coupon_challenge_types WHERE challenge_type <> 'ONE_STEP') THEN
    RAISE EXCEPTION 'ONE_STEP_ONLY_COUPON_TYPES_PRESENT' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.challenge_models
     WHERE model_code = 'PROP_VENTURAS_ONE_STEP' AND challenge_type = 'ONE_STEP'
  ) THEN
    RAISE EXCEPTION 'ONE_STEP_ONLY_MODEL_MISSING' USING ERRCODE = '23514';
  END IF;
END $$;
--> statement-breakpoint

-- 2. Catalog: children first. A referenced row violates its NO ACTION foreign key and aborts.
DELETE FROM public.challenge_products
 WHERE challenge_type <> 'ONE_STEP'
    OR model_id IS NULL
    OR model_id <> (SELECT id FROM public.challenge_models WHERE model_code = 'PROP_VENTURAS_ONE_STEP');
--> statement-breakpoint
DELETE FROM public.challenge_model_phase_rules
 WHERE rule_version_id IN (
   SELECT id FROM public.challenge_model_rule_versions
    WHERE model_id <> (SELECT id FROM public.challenge_models WHERE model_code = 'PROP_VENTURAS_ONE_STEP'));
--> statement-breakpoint
DELETE FROM public.challenge_model_rule_versions
 WHERE model_id <> (SELECT id FROM public.challenge_models WHERE model_code = 'PROP_VENTURAS_ONE_STEP');
--> statement-breakpoint
DELETE FROM public.challenge_models WHERE model_code <> 'PROP_VENTURAS_ONE_STEP';
--> statement-breakpoint

-- 3. Retired public-number counters (nothing can allocate from them any more).
DELETE FROM public.display_id_counters WHERE namespace IN ('CHALLENGE_2S', 'CHALLENGE_3S');
--> statement-breakpoint

-- 4. One evaluation type. Every table was just verified (or emptied) above, so the new CHECKs
-- validate immediately.
ALTER TABLE public.challenge_models DROP CONSTRAINT challenge_models_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.challenge_models ADD CONSTRAINT challenge_models_challenge_type_check CHECK (challenge_type = 'ONE_STEP');
--> statement-breakpoint
ALTER TABLE public.challenge_products DROP CONSTRAINT challenge_products_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.challenge_products ADD CONSTRAINT challenge_products_challenge_type_check CHECK (challenge_type = 'ONE_STEP');
--> statement-breakpoint
ALTER TABLE public.challenges DROP CONSTRAINT challenges_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.challenges ADD CONSTRAINT challenges_challenge_type_check CHECK (challenge_type = 'ONE_STEP');
--> statement-breakpoint
ALTER TABLE public.coupon_challenge_types DROP CONSTRAINT coupon_challenge_types_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.coupon_challenge_types ADD CONSTRAINT coupon_challenge_types_challenge_type_check CHECK (challenge_type = 'ONE_STEP');
