-- PIPZORA-LEGACY-PURGE-002: exact, unreferenced historical seed catalog only.
-- Migration authority is bounded by catalog identity and complete-state validation,
-- not a local/test connection flag. Fresh initialization works in every environment.
-- Historical financial protections remain intact. Populated references fail closed.
DO $$
DECLARE
  legacy_codes text[] := ARRAY[
    'PIPZORA_PULSE','PIPZORA_STRIKE','PIPZORA_VECTOR','PIPZORA_APEX',
    'PIPZORA_FLUX','PIPZORA_SURGE','PIPZORA_IGNITE','PIPZORA_PRECISION',
    'PIPZORA_DELTA','PIPZORA_NEXUS','PIPZORA_PIVOT','PIPZORA_VERTEX',
    'PIPZORA_PRIME','PIPZORA_MATRIX','PIPZORA_AXIS','PIPZORA_MOMENTUM',
    'PIPZORA_ASCEND','PIPZORA_CASCADE','PIPZORA_HORIZON','PIPZORA_ODYSSEY',
    'PIPZORA_TRIAD','PIPZORA_SUMMIT','PIPZORA_CONTINUUM','PIPZORA_LADDER'
  ];
  model_ids uuid[];
  rule_ids uuid[];
  phase_ids uuid[];
  product_ids uuid[];
  reference_patterns text[];
  relation record;
  has_reference boolean;
  retired_counts bigint[];
  target_ids uuid[];
  source_ids uuid[];
BEGIN
  -- Serialize catalog writers before discovering targets or their dependencies.
  LOCK TABLE public.challenge_models,public.challenge_model_rule_versions,
    public.challenge_model_phase_rules,public.challenge_products IN SHARE ROW EXCLUSIVE MODE;
  SELECT array_agg(md5('pipzora:model:' || code)::uuid),
         array_agg(md5('pipzora:rule:' || code || ':1')::uuid)
    INTO model_ids,rule_ids FROM unnest(legacy_codes) code;
  SELECT array_agg(md5('pipzora:phase:' || code || ':' || phase::text)::uuid)
    INTO phase_ids FROM unnest(legacy_codes) WITH ORDINALITY AS model(code,number)
    CROSS JOIN LATERAL generate_series(1,CASE WHEN number<=8 THEN 1 WHEN number<=16 THEN 2 ELSE 3 END) phase;
  SELECT array_agg(id) INTO product_ids FROM (
    SELECT md5('pipzora:sku:' || code || ':' || size::text)::uuid AS id
      FROM unnest(legacy_codes) code CROSS JOIN (VALUES (5000.00000000),(10000.00000000)) sizes(size)
    UNION ALL
    SELECT md5('pipzora:sku:PIPZORA_ONE_STEP:' || size::text)::uuid
      FROM (VALUES (5000.00000000),(10000.00000000),(25000.00000000),(50000.00000000),
                   (100000.00000000),(200000.00000000)) sizes(size)
  ) obsolete;

  -- Only the complete historical manifest or its complete absence is valid.
  -- Missing even one seed is an unexplained partial purge, never permission to
  -- delete the remainder. The clean path still executes every check below.
  retired_counts := ARRAY[
    (SELECT count(*) FROM public.challenge_models WHERE id=ANY(model_ids)),
    (SELECT count(*) FROM public.challenge_model_rule_versions WHERE id=ANY(rule_ids)),
    (SELECT count(*) FROM public.challenge_model_phase_rules WHERE id=ANY(phase_ids)),
    (SELECT count(*) FROM public.challenge_products WHERE id=ANY(product_ids))
  ];
  IF retired_counts<>ARRAY[24,24,48,54]::bigint[] AND retired_counts<>ARRAY[0,0,0,0]::bigint[] THEN
    RAISE EXCEPTION 'LEGACY_PURGE_PARTIAL_CATALOG_STATE' USING ERRCODE='23514';
  END IF;

  IF EXISTS(SELECT 1 FROM public.challenge_models
      WHERE (id=ANY(model_ids) OR model_code=ANY(legacy_codes))
        AND (id IS DISTINCT FROM md5('pipzora:model:' || model_code)::uuid
          OR model_code<>ALL(legacy_codes) OR status<>'RETIRED'
          OR model_number IS DISTINCT FROM array_position(legacy_codes,model_code)
          OR challenge_type IS DISTINCT FROM CASE WHEN model_number<=8 THEN 'ONE_STEP'
            WHEN model_number<=16 THEN 'TWO_STEP' ELSE 'THREE_STEP' END))
    OR EXISTS(SELECT 1 FROM public.challenge_products p
      LEFT JOIN public.challenge_models m ON m.id=p.model_id
      WHERE (p.id=ANY(product_ids) OR p.model_id=ANY(model_ids)
        OR (p.model_id=md5('pipzora:model:PIPZORA_ONE_STEP')::uuid AND p.billing_kind='ONE_TIME'))
        AND (p.id<>ALL(product_ids) OR p.status<>'RETIRED' OR p.billing_kind<>'ONE_TIME'
          OR p.model_id IS NULL OR p.model_rule_version_id IS NULL
          OR p.currency<>'USD' OR p.challenge_type IS DISTINCT FROM m.challenge_type
          OR p.id IS DISTINCT FROM md5('pipzora:sku:' || m.model_code || ':' || p.account_size::text)::uuid
          OR p.model_rule_version_id IS DISTINCT FROM md5('pipzora:rule:' || m.model_code || ':' ||
            CASE WHEN m.model_code='PIPZORA_ONE_STEP' THEN '2' ELSE '1' END)::uuid))
    OR EXISTS(SELECT 1 FROM public.challenge_model_rule_versions v
      LEFT JOIN public.challenge_models m ON m.id=v.model_id
      WHERE (v.id=ANY(rule_ids) OR v.model_id=ANY(model_ids))
        AND (v.id IS DISTINCT FROM md5('pipzora:rule:' || m.model_code || ':1')::uuid
          OR v.id<>ALL(rule_ids) OR v.rule_version<>1 OR v.status<>'ACTIVE'))
    OR EXISTS(SELECT 1 FROM public.challenge_model_phase_rules p
      LEFT JOIN public.challenge_model_rule_versions v ON v.id=p.rule_version_id
      LEFT JOIN public.challenge_models m ON m.id=v.model_id
      WHERE (p.id=ANY(phase_ids) OR p.rule_version_id=ANY(rule_ids))
        AND (p.id<>ALL(phase_ids)
          OR p.id IS DISTINCT FROM md5('pipzora:phase:' || m.model_code || ':' || p.phase_number::text)::uuid
          OR p.phase_number>CASE WHEN m.model_number<=8 THEN 1 WHEN m.model_number<=16 THEN 2 ELSE 3 END))
  THEN
    RAISE EXCEPTION 'LEGACY_PURGE_UNREVIEWED_CATALOG_IDENTITY' USING ERRCODE='23514';
  END IF;

  -- Catch catalog references outside the exact seed deletion manifest as well.
  IF EXISTS(SELECT 1 FROM public.challenge_products
      WHERE id<>ALL(product_ids) AND (model_id=ANY(model_ids) OR model_rule_version_id=ANY(rule_ids)))
    OR EXISTS(SELECT 1 FROM public.challenge_model_rule_versions WHERE id=ANY(rule_ids) AND model_id<>ALL(model_ids))
    OR EXISTS(SELECT 1 FROM public.challenge_model_phase_rules WHERE id=ANY(phase_ids) AND rule_version_id<>ALL(rule_ids))
  THEN
    RAISE EXCEPTION 'LEGACY_PURGE_SHARED_CATALOG_REFERENCE' USING ERRCODE='23514';
  END IF;

  SELECT array_agg('%' || lower(token) || '%') INTO reference_patterns
    FROM unnest(legacy_codes || model_ids::text[] || rule_ids::text[] || phase_ids::text[] || product_ids::text[]) token;
  -- FKs alone miss JSON snapshots, polymorphic outbox/audit/ledger references,
  -- idempotency results and provider metadata. Inspect every public base table.
  -- Take read locks against concurrent writes for the transaction's entire scan.
  FOR relation IN SELECT n.nspname,c.relname FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p')
      AND (n.nspname='public' OR EXISTS(SELECT 1 FROM pg_catalog.pg_constraint fk
        WHERE fk.contype='f' AND fk.conrelid=c.oid AND fk.confrelid IN (
          'public.challenge_models'::regclass,'public.challenge_model_rule_versions'::regclass,
          'public.challenge_model_phase_rules'::regclass,'public.challenge_products'::regclass)))
      AND c.oid NOT IN ('public.challenge_models'::regclass,'public.challenge_model_rule_versions'::regclass,
        'public.challenge_model_phase_rules'::regclass,'public.challenge_products'::regclass)
    ORDER BY n.nspname,c.relname
  LOOP
    EXECUTE format('LOCK TABLE %I.%I IN SHARE MODE',relation.nspname,relation.relname);
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I AS dependency_row WHERE lower(to_jsonb(dependency_row)::text) LIKE ANY($1))',relation.nspname,relation.relname)
      INTO has_reference USING reference_patterns;
    IF has_reference THEN
      RAISE EXCEPTION 'LEGACY_PURGE_DEPENDENCY_PRESENT: %.%',relation.nspname,relation.relname USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- FK targets may be any unique key, including numeric or composite keys.
  -- JSON token scans cannot prove absence of those dependencies. Join each FK's
  -- actual ordered column pairs, then limit the target by its exact manifest ID.
  FOR relation IN
    SELECT fk.conrelid,fk.confrelid,source_namespace.nspname AS source_schema,
      source.relname AS source_table,target_namespace.nspname AS target_schema,
      target.relname AS target_table,
      (SELECT string_agg(format('dependency_row.%I=target_row.%I',source_column.attname,target_column.attname),' AND ' ORDER BY columns.ordinality)
        FROM unnest(fk.conkey,fk.confkey) WITH ORDINALITY AS columns(source_number,target_number,ordinality)
        JOIN pg_catalog.pg_attribute source_column ON source_column.attrelid=fk.conrelid AND source_column.attnum=columns.source_number
        JOIN pg_catalog.pg_attribute target_column ON target_column.attrelid=fk.confrelid AND target_column.attnum=columns.target_number) AS join_condition
    FROM pg_catalog.pg_constraint fk
    JOIN pg_catalog.pg_class source ON source.oid=fk.conrelid
    JOIN pg_catalog.pg_namespace source_namespace ON source_namespace.oid=source.relnamespace
    JOIN pg_catalog.pg_class target ON target.oid=fk.confrelid
    JOIN pg_catalog.pg_namespace target_namespace ON target_namespace.oid=target.relnamespace
    WHERE fk.contype='f' AND fk.confrelid IN (
      'public.challenge_models'::regclass,'public.challenge_model_rule_versions'::regclass,
      'public.challenge_model_phase_rules'::regclass,'public.challenge_products'::regclass)
    ORDER BY source_namespace.nspname,source.relname,fk.conname
  LOOP
    target_ids := CASE relation.confrelid
      WHEN 'public.challenge_models'::regclass THEN model_ids
      WHEN 'public.challenge_model_rule_versions'::regclass THEN rule_ids
      WHEN 'public.challenge_model_phase_rules'::regclass THEN phase_ids
      WHEN 'public.challenge_products'::regclass THEN product_ids END;
    source_ids := CASE relation.conrelid
      WHEN 'public.challenge_models'::regclass THEN model_ids
      WHEN 'public.challenge_model_rule_versions'::regclass THEN rule_ids
      WHEN 'public.challenge_model_phase_rules'::regclass THEN phase_ids
      WHEN 'public.challenge_products'::regclass THEN product_ids ELSE NULL END;
    -- Only exact rows already in the deletion manifest may reference one another.
    -- Current catalog rows and every noncatalog row remain protected.
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I AS dependency_row JOIN %I.%I AS target_row ON %s WHERE target_row.id=ANY($1)%s)',
      relation.source_schema,relation.source_table,relation.target_schema,relation.target_table,relation.join_condition,
      CASE WHEN source_ids IS NULL THEN '' ELSE ' AND dependency_row.id<>ALL($2)' END)
      INTO has_reference USING target_ids,source_ids;
    IF has_reference THEN
      RAISE EXCEPTION 'LEGACY_PURGE_DEPENDENCY_PRESENT: %.%',relation.source_schema,relation.source_table USING ERRCODE='23514';
    END IF;
  END LOOP;

  DELETE FROM public.challenge_products WHERE id=ANY(product_ids);
  DELETE FROM public.challenge_model_phase_rules WHERE id=ANY(phase_ids);
  DELETE FROM public.challenge_model_rule_versions WHERE id=ANY(rule_ids);
  DELETE FROM public.challenge_models WHERE id=ANY(model_ids);

  IF (SELECT count(*) FROM public.challenge_models)<>1
    OR NOT EXISTS(SELECT 1 FROM public.challenge_models
      WHERE id=md5('pipzora:model:PIPZORA_ONE_STEP')::uuid AND model_code='PIPZORA_ONE_STEP'
        AND status='ACTIVE' AND challenge_type='ONE_STEP')
    OR (SELECT count(*) FROM public.challenge_products)<>5
    OR EXISTS(SELECT 1 FROM public.challenge_products p
      LEFT JOIN (VALUES (10000::numeric,9::numeric),(25000,19),(50000,29),(100000,49),(200000,99)) price(size,fee)
        ON p.account_size=price.size AND p.base_price=price.fee
      WHERE price.size IS NULL OR p.billing_kind<>'WEEKLY' OR p.status<>'ACTIVE' OR p.currency<>'USD'
        OR p.challenge_type<>'ONE_STEP' OR p.model_id IS DISTINCT FROM md5('pipzora:model:PIPZORA_ONE_STEP')::uuid
        OR p.id<>md5('P0-BIZ-001-WEEKLY-' || price.size::text)::uuid
        OR NOT EXISTS(SELECT 1 FROM public.challenge_model_rule_versions v
          WHERE v.id=p.model_rule_version_id AND v.model_id=p.model_id AND v.status='ACTIVE'
            AND v.daily_loss_percent=2 AND v.overall_loss_percent=4 AND v.consistency_percent=35
            AND (SELECT count(*) FROM public.challenge_model_phase_rules phase WHERE phase.rule_version_id=v.id)=1
            AND EXISTS(SELECT 1 FROM public.challenge_model_phase_rules phase WHERE phase.rule_version_id=v.id
              AND phase.phase_number=1 AND phase.profit_target_percent=12)))
  THEN
    RAISE EXCEPTION 'LEGACY_PURGE_CURRENT_CATALOG_INVARIANT_FAILED' USING ERRCODE='23514';
  END IF;
END $$;
