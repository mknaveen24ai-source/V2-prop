import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseClient } from "../client/index.js";

/** One repeatable, READ ONLY snapshot. Does not apply migrations or invoke financial writers. */
export async function inspectMigration0040(
  database: DatabaseClient,
  migrationsFolder: string,
  engineRuntimeRoles: readonly string[] = [],
) {
  const connection = await database.pool.connect();
  try {
    await connection.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await connection.query("SET LOCAL statement_timeout='15s'");
    await connection.query("SET LOCAL lock_timeout='1s'");
    const blockers: string[] = [];
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string; when: number }[] };
    const chainExists = (
      await connection.query<{ exists: boolean }>(
        "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists",
      )
    ).rows[0]!.exists;
    if (!chainExists) blockers.push("MIGRATION_CHAIN_UNAVAILABLE");
    const chain = chainExists
      ? await connection.query<{ hash: string; created_at: string }>(
          "SELECT hash,created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at,id",
        )
      : { rows: [] };
    if (chain.rows.length < 40 || chain.rows.length > journal.entries.length)
      blockers.push("MIGRATION_CHAIN_LENGTH_INCOMPATIBLE");
    for (let i = 0; i < chain.rows.length; i++) {
      const entry = journal.entries[i];
      if (!entry) break;
      const hash = createHash("sha256")
        .update(await readFile(join(migrationsFolder, entry.tag + ".sql")))
        .digest("hex");
      if (chain.rows[i]!.hash !== hash || chain.rows[i]!.created_at !== String(entry.when))
        blockers.push("MIGRATION_CHAIN_HASH_OR_ORDER_MISMATCH");
    }
    const columns = await connection.query<{ table_name: string; column_name: string }>(
      `SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[])`,
      [
        [
          "trading_accounts",
          "funded_accounts",
          "funded_account_instances",
          "drawdown_states",
          "account_day_authorities",
          "daily_risk_states",
          "risk_boundary_quotes",
        ],
      ],
    );
    for (const [table, column] of [
      ["trading_accounts", "starting_balance"],
      ["funded_accounts", "original_funded_size"],
      ["funded_account_instances", "trading_account_id"],
      ["drawdown_states", "rule_percent"],
      ["account_day_authorities", "starting_day"],
      ["daily_risk_states", "provenance"],
      ["risk_boundary_quotes", "provider_timestamp"],
    ]) {
      if (!columns.rows.some((row) => row.table_name === table && row.column_name === column))
        blockers.push("REQUIRED_SCHEMA_COLUMN_MISSING");
    }
    let outcomes: Record<string, number> | null = null;
    // This read-only inspection runs on both sides of migration 0057: an upgrade candidate that
    // has not reached 0040 still carries the risk clock under its pre-rename name.
    const clock = (
      await connection.query<{ renamed: boolean }>(
        "SELECT to_regprocedure('public.prop_venturas_risk_now()') IS NOT NULL AS renamed",
      )
    ).rows[0]!.renamed
      ? "public.prop_venturas_risk_now()"
      : "public.pipzora_risk_now()";
    if (!blockers.includes("REQUIRED_SCHEMA_COLUMN_MISSING")) {
      const result = await connection.query<Record<string, number>>(`WITH evidence AS (
        SELECT t.id,day.starting_day,
          count(i.id) OVER(PARTITION BY t.id) AS mappings,
          f.id AS funded_id,
          (f.id IS NOT NULL AND (f.original_funded_size<=0 OR f.original_funded_size='NaN'::numeric OR t.starting_balance<>f.original_funded_size)) AS principal_inconsistent,
          (d.trading_account_id IS NULL OR d.drawdown_type<>'STATIC' OR d.highest_balance IS NOT NULL OR d.rule_percent<>2) AS drawdown_policy_incompatible,
          EXISTS(SELECT 1 FROM daily_risk_states legacy WHERE legacy.trading_account_id=t.id AND legacy.provenance='LEGACY_UNVERIFIED') AS legacy_daily_evidence,
          (f.id IS NOT NULL AND f.original_funded_size>0 AND f.original_funded_size<>'NaN'::numeric
            AND t.starting_balance=f.original_funded_size AND d.drawdown_type='STATIC'
            AND d.highest_balance IS NULL AND d.rule_percent=2) IS TRUE AS adopted,
          (day.starting_day IS NULL OR day.effective_day IS NULL OR day.status<>'OPEN'
            OR day.effective_day<>(${clock} AT TIME ZONE 'UTC')::date OR public.account_day_history_issue(t.id,(${clock} AT TIME ZONE 'UTC')::date) IS NOT NULL) AS history_unproven
        FROM trading_accounts t LEFT JOIN funded_account_instances i ON i.trading_account_id=t.id
          LEFT JOIN funded_accounts f ON f.id=i.funded_account_id LEFT JOIN drawdown_states d ON d.trading_account_id=t.id
          LEFT JOIN account_day_authorities day ON day.trading_account_id=t.id WHERE t.purpose='FUNDED'
      ) SELECT count(DISTINCT id)::int AS funded_accounts,
        count(DISTINCT id) FILTER(WHERE adopted)::int AS likely_adopted,
        count(DISTINCT id) FILTER(WHERE NOT adopted)::int AS likely_quarantined,
        count(DISTINCT id) FILTER(WHERE mappings>1)::int AS conflicting_mappings,
        count(DISTINCT id) FILTER(WHERE funded_id IS NULL)::int AS missing_principal_mapping,
        count(DISTINCT id) FILTER(WHERE history_unproven)::int AS history_unproven,
        count(DISTINCT id) FILTER(WHERE principal_inconsistent)::int AS principal_inconsistent,
        count(DISTINCT id) FILTER(WHERE drawdown_policy_incompatible)::int AS drawdown_policy_incompatible,
        count(DISTINCT id) FILTER(WHERE legacy_daily_evidence)::int AS legacy_daily_evidence FROM evidence`);
      outcomes = result.rows[0]!;
      if (outcomes["conflicting_mappings"]) blockers.push("FUNDED_ADOPTION_JOIN_NOT_UNIQUE");
    }
    const functions = [
      "assert_account_day_write(uuid,timestamp with time zone,boolean)",
      "freeze_account_day(uuid)",
      "witness_account_day_fence(uuid,uuid)",
      "capture_account_day_boundary(uuid,date)",
      "release_account_day(uuid,uuid,date)",
      "begin_account_terminal_reduction(uuid,timestamp with time zone)",
      "record_risk_boundary_quote(timestamp with time zone,text,numeric,numeric,text,text,timestamp with time zone,timestamp with time zone)",
    ];
    const requiredEngineTableGrants: Record<string, readonly string[]> = {
      trading_accounts: ["SELECT", "UPDATE"],
      positions: ["SELECT", "UPDATE"],
      orders: ["SELECT", "INSERT", "UPDATE"],
      trade_executions: ["SELECT", "INSERT"],
      account_events: ["SELECT", "INSERT"],
      outbox_messages: ["SELECT", "INSERT", "UPDATE"],
      daily_risk_states: ["SELECT", "INSERT"],
      drawdown_states: ["SELECT", "UPDATE"],
      account_day_authorities: ["SELECT"],
      risk_boundary_captures: ["SELECT"],
      risk_boundary_quotes: ["SELECT"],
      instrument_session_schedules: ["SELECT"],
      friday_close_intents: ["SELECT", "INSERT", "UPDATE"],
      friday_close_attempts: ["SELECT", "INSERT", "UPDATE"],
      worker_heartbeats: ["SELECT", "INSERT", "UPDATE"],
    };
    const grants: {
      roleExists: boolean;
      ownerOrSuperuser: boolean;
      missingExecute: number;
      missingTablePrivileges: number;
      postMigrationFunctionsUnavailable: number;
    }[] = [];
    for (const role of engineRuntimeRoles) {
      const row = (
        await connection.query<{ exists: boolean; trusted: boolean }>(
          "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1) AS exists,EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1 AND rolsuper) OR $1=pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='public.trading_accounts'::regclass)) AS trusted",
          [role],
        )
      ).rows[0]!;
      let missingTablePrivileges = 0;
      if (row.exists)
        for (const [table, privileges] of Object.entries(requiredEngineTableGrants)) {
          for (const privilege of privileges) {
            const allowed = (
              await connection.query<{ allowed: boolean }>(
                "SELECT has_table_privilege($1,$2,$3) AS allowed",
                [role, "public." + table, privilege],
              )
            ).rows[0]!.allowed;
            if (!allowed) missingTablePrivileges++;
          }
        }
      let missingExecute = 0,
        postMigrationFunctionsUnavailable = 0;
      if (row.exists)
        for (const signature of functions) {
          const fn = (
            await connection.query<{ oid: string | null }>(
              "SELECT to_regprocedure($1)::text AS oid",
              ["public." + signature],
            )
          ).rows[0]!.oid;
          if (fn === null) {
            postMigrationFunctionsUnavailable++;
            continue;
          }
          const allowed = (
            await connection.query<{ allowed: boolean }>(
              "SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed",
              [role, fn],
            )
          ).rows[0]!.allowed;
          if (!allowed) missingExecute++;
        }
      grants.push({
        roleExists: row.exists,
        ownerOrSuperuser: row.trusted,
        missingExecute,
        missingTablePrivileges,
        postMigrationFunctionsUnavailable,
      });
      if (!row.exists || missingExecute || missingTablePrivileges)
        blockers.push("RUNTIME_FUNCTION_GRANTS_REQUIRE_REVIEW");
    }
    await connection.query("ROLLBACK");
    return {
      readOnly: true,
      appliedMigrations: chain.rows.length,
      migration0040AlreadyApplied: chain.rows.length >= 41,
      outcomes,
      blockers: [...new Set(blockers)],
      engineRuntimeGrants: grants,
      requiredEngineFunctions: functions,
      requiredEngineTableGrants,
      phase3AdditionalEngineFunctions: [
        "begin_friday_close_reduction(uuid,uuid,text,timestamp with time zone)",
        "begin_friday_order_cancellations(uuid[],uuid,timestamp with time zone)",
      ],
      phase3AdditionalWorkerFunctions: [
        "begin_friday_order_cancellations(uuid[],uuid,timestamp with time zone)",
      ],
      limitations: [
        "Counts classify the migration adoption predicate, not production recovery eligibility.",
        "Missing history remains restricted independently of policy adoption.",
        "Review least-privilege table grants and new function grants with compatible binaries.",
        "Not a migration rehearsal or backup/restore proof.",
      ],
      actions: engineRuntimeRoles.length
        ? []
        : [
            "Supply Engine runtime roles for Engine grant inspection; API and Worker grants require separate least-privilege review.",
          ],
    };
  } finally {
    await connection.query("ROLLBACK").catch(() => undefined);
    connection.release();
  }
}
