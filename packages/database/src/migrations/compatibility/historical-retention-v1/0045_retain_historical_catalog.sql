-- LOCAL-CATALOG-COMPATIBILITY-001 / historical-retention-v1.
-- Semantically supersedes 0045_legacy_catalog_purge: retain the entire exact manifest.
-- References are expected historical evidence, never reasons for deletion/remapping.
-- Original 0045 did not execute. Every pre-existing reference is compared at postflight.
DO $$
DECLARE item record; mismatch boolean; ignored text[];
BEGIN
  IF to_regclass('pg_temp.compat_preserved_rows') IS NULL THEN
    RAISE EXCEPTION 'COMPAT_PREFLIGHT_REQUIRED' USING ERRCODE='23514';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('challenge_models',25),('challenge_model_rule_versions',26),
    ('challenge_model_phase_rules',50),('challenge_products',59)) manifest(name,total)
  LOOP
    ignored := CASE WHEN item.name='challenge_products'
      THEN ARRAY['updated_at','created_at']::text[] ELSE ARRAY[]::text[] END;
    EXECUTE format('SELECT (SELECT count(*) FROM public.%1$I)<>$1 OR EXISTS (
      SELECT 1 FROM public.%1$I actual FULL JOIN pg_temp.compat_expected_%1$I expected USING (id)
      WHERE (to_jsonb(actual)-$2) IS DISTINCT FROM (to_jsonb(expected)-$2))',item.name)
      INTO mismatch USING item.total,ignored;
    IF mismatch THEN
      RAISE EXCEPTION 'COMPAT_RETAINED_CATALOG_INVALID: %',item.name USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.challenge_models WHERE status='RETIRED')<>24
    OR (SELECT count(*) FROM public.challenge_products WHERE status='RETIRED')<>54
    OR (SELECT count(*) FROM public.challenge_products WHERE status='ACTIVE' AND billing_kind='WEEKLY')<>5
    OR EXISTS(SELECT 1 FROM public.challenge_products p JOIN public.challenge_models m ON m.id=p.model_id
      WHERE p.status='ACTIVE' AND (m.status<>'ACTIVE' OR m.model_code<>'PIPZORA_ONE_STEP')) THEN
    RAISE EXCEPTION 'COMPAT_RETAINED_SALE_ELIGIBILITY_INVALID' USING ERRCODE='23514';
  END IF;
END $$;
