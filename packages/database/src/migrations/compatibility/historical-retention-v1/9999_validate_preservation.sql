-- LOCAL-CATALOG-COMPATIBILITY-001 / historical-retention-v1.
-- Validate every original business column and identity before committing anything.
-- Four precise catalog/allocator changes below are authorized; all other pre-existing
-- rows, including opaque purchase/provider/idempotency/outbox JSON, must be equal.
DO $$
DECLARE item record; expected_rows jsonb; actual_rows jsonb; canonical_rule uuid;
  required_counter numeric; old_counter jsonb; next_counter jsonb;
BEGIN
  SELECT id INTO STRICT canonical_rule FROM public.challenge_model_rule_versions
    WHERE model_id=md5('pipzora:model:PIPZORA_ONE_STEP')::uuid AND status='ACTIVE' AND rule_version=3
      AND duration_days IS NULL;
  SELECT GREATEST(COALESCE(max(display_number)::numeric,0)+1,1) INTO required_counter FROM public.users;
  FOR item IN SELECT * FROM pg_temp.compat_preserved_rows ORDER BY table_name LOOP
    expected_rows:=item.rows;
    IF item.table_name='challenge_model_rule_versions' THEN
      SELECT COALESCE(jsonb_agg(CASE WHEN row->>'id'=md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid::text
        THEN row || jsonb_build_object('status','SUPERSEDED') ELSE row END),'[]'::jsonb)
        INTO expected_rows FROM jsonb_array_elements(expected_rows) row;
      expected_rows:=expected_rows || (SELECT jsonb_build_array(to_jsonb(v))
        FROM public.challenge_model_rule_versions v WHERE id=canonical_rule);
    ELSIF item.table_name='challenge_model_phase_rules' THEN
      expected_rows:=expected_rows || (SELECT jsonb_agg(to_jsonb(p))
        FROM public.challenge_model_phase_rules p WHERE rule_version_id=canonical_rule);
    ELSIF item.table_name='challenge_products' THEN
      SELECT COALESCE(jsonb_agg(CASE WHEN row->>'status'='ACTIVE' AND row->>'billing_kind'='WEEKLY'
        AND row->>'model_id'=md5('pipzora:model:PIPZORA_ONE_STEP')::uuid::text
        THEN row || jsonb_build_object('model_rule_version_id',canonical_rule,
          'product_version',3,'updated_at',CURRENT_TIMESTAMP) ELSE row END),'[]'::jsonb)
        INTO expected_rows FROM jsonb_array_elements(expected_rows) row;
    ELSIF item.table_name='display_id_counters' THEN
      SELECT row INTO old_counter FROM jsonb_array_elements(expected_rows) row WHERE row->>'namespace'='USER';
      IF old_counter IS NULL OR (old_counter->>'next_value')::numeric<required_counter THEN
        next_counter:=jsonb_build_object('namespace','USER','next_value',required_counter,
          'updated_at',CURRENT_TIMESTAMP);
        SELECT COALESCE(jsonb_agg(row),'[]'::jsonb) INTO expected_rows
          FROM jsonb_array_elements(expected_rows) row WHERE row->>'namespace'<>'USER';
        expected_rows:=expected_rows || jsonb_build_array(next_counter);
      END IF;
    END IF;
    -- Project exactly the columns present at preflight: added nullable/default
    -- schema fields are permitted, changes to any historical column are not.
    EXECUTE format('SELECT COALESCE(jsonb_agg(projected ORDER BY projected::text),''[]''::jsonb)
      FROM (SELECT (SELECT jsonb_object_agg(key,value) FROM jsonb_each(to_jsonb(row))
        WHERE key=ANY($1)) AS projected FROM public.%I row) snapshot',item.table_name)
      INTO actual_rows USING item.original_columns;
    SELECT COALESCE(jsonb_agg(row ORDER BY row::text),'[]'::jsonb) INTO expected_rows
      FROM jsonb_array_elements(expected_rows) row;
    IF actual_rows IS DISTINCT FROM expected_rows THEN
      -- Table identity only: never expose private row JSON in a thrown error.
      RAISE EXCEPTION 'COMPAT_PROTECTED_ROWS_CHANGED: %',item.table_name USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.challenge_models WHERE status='RETIRED')<>24
    OR (SELECT count(*) FROM public.challenge_products WHERE status='RETIRED')<>54
    OR (SELECT count(*) FROM public.challenge_model_rule_versions v JOIN public.challenge_models m ON m.id=v.model_id
      WHERE m.status='RETIRED')<>24
    OR (SELECT count(*) FROM public.challenge_model_phase_rules p JOIN public.challenge_model_rule_versions v ON v.id=p.rule_version_id
      JOIN public.challenge_models m ON m.id=v.model_id WHERE m.status='RETIRED')<>48 THEN
    RAISE EXCEPTION 'COMPAT_COMPLETE_HISTORY_NOT_RETAINED' USING ERRCODE='23514';
  END IF;
END $$;
