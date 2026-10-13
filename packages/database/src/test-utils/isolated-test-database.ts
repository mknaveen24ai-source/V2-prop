import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createDatabaseClient } from "../client/index.js";
import { applyMigrations } from "../migrations/migrate.js";
import { setBalanceMutationSource } from "../operations/balance-mutation-source.js";
import { withTransaction } from "../transactions/index.js";
import type { DatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { DatabaseClient } from "../client/index.js";
import type { QueryResult, QueryResultRow } from "pg";

const SAFE_TEST_DATABASE_NAME = /^[a-z][a-z0-9_]{0,33}_test$/;
const SAFE_ISOLATED_DATABASE_NAME = /^[a-z][a-z0-9_]*_test_vitest_[a-f0-9]{16}$/;
const PROTECTED_DATABASE_NAMES = new Set(["postgres", "template0", "template1"]);
const destructiveAuthorizationBrand: unique symbol = Symbol("DestructiveTestDatabaseAuthorization");
const isolatedDatabaseBrand: unique symbol = Symbol("IsolatedTestDatabase");

interface DestructiveAuthorizationDetails {
  readonly databaseUrl: string;
}

interface ParameterizedQueryExecutor {
  query<Row extends QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

interface CurrentDatabaseRow extends QueryResultRow {
  readonly current_database: unknown;
}

interface PostgreSqlError {
  readonly code?: unknown;
}

const destructiveAuthorizations = new WeakMap<
  DestructiveTestDatabaseAuthorization,
  DestructiveAuthorizationDetails
>();
const isolatedDatabases = new WeakSet<IsolatedTestDatabase>();

export interface DestructiveTestDatabaseAuthorization {
  readonly [destructiveAuthorizationBrand]: true;
}

export interface IsolatedTestDatabaseOptions {
  readonly authorization: DestructiveTestDatabaseAuthorization;
  readonly migrationsFolder: string;
}

export interface IsolatedTestDatabase {
  readonly [isolatedDatabaseBrand]: true;
  readonly client: DatabaseClient;
  readonly databaseName: string;
  close(): Promise<void>;
  destroy(): Promise<void>;
}

export interface ChallengeCheckoutFixtureInput {
  readonly checkoutId?: string;
  readonly userId: string;
  readonly challengeProductId: string;
  readonly productSnapshot: Readonly<Record<string, unknown>>;
  readonly unitBaseAmount: string;
  readonly unitDiscountAmount?: string;
  readonly unitFinalAmount: string;
  readonly codeApplicationType?: "NONE" | "COUPON" | "AFFILIATE";
  readonly status?: "AWAITING_PAYMENT" | "COMPLETED" | "CANCELLED" | "EXPIRED" | "REFUNDED";
  readonly createdAt: Date | string;
  readonly completedAt?: Date | string | null;
}

export class UnsafeTestDatabaseError extends Error {
  override readonly name = "UnsafeTestDatabaseError";
}

function parsePostgresUrl(databaseUrl: string): URL {
  const parsed = new URL(databaseUrl);

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new UnsafeTestDatabaseError("Test database URL must use PostgreSQL");
  }

  return parsed;
}

function databaseNameFromUrl(databaseUrl: URL): string {
  return decodeURIComponent(databaseUrl.pathname.slice(1));
}

function assertSafeBaseTestDatabaseName(databaseName: string): void {
  if (PROTECTED_DATABASE_NAMES.has(databaseName) || !SAFE_TEST_DATABASE_NAME.test(databaseName)) {
    throw new UnsafeTestDatabaseError(
      "Destructive database test tooling requires a dedicated database ending in _test",
    );
  }
}

function quoteGeneratedDatabaseName(databaseName: string): string {
  if (!SAFE_ISOLATED_DATABASE_NAME.test(databaseName)) {
    throw new UnsafeTestDatabaseError("Generated isolated test database name is unsafe");
  }

  return `"${databaseName}"`;
}

function authorizationDetails(
  authorization: DestructiveTestDatabaseAuthorization,
): DestructiveAuthorizationDetails {
  const details = destructiveAuthorizations.get(authorization);

  if (details === undefined) {
    throw new UnsafeTestDatabaseError("Destructive test database authorization is invalid");
  }

  return details;
}

function assertFactoryCreatedDatabase(database: IsolatedTestDatabase): void {
  if (!isolatedDatabases.has(database)) {
    throw new UnsafeTestDatabaseError("Isolated test database capability is invalid");
  }
}

export function authorizeDestructiveTestDatabase(
  config: DatabaseToolingConfig,
): DestructiveTestDatabaseAuthorization {
  if (config.appEnv !== "test" || !config.allowDestructiveTestDatabase) {
    throw new UnsafeTestDatabaseError(
      "Destructive database test tooling requires APP_ENV=test and ALLOW_DESTRUCTIVE_TEST_DATABASE=true",
    );
  }

  const databaseUrl = parsePostgresUrl(config.databaseUrl);
  assertSafeBaseTestDatabaseName(databaseNameFromUrl(databaseUrl));

  const authorization = Object.freeze({
    [destructiveAuthorizationBrand]: true as const,
  });
  destructiveAuthorizations.set(authorization, { databaseUrl: config.databaseUrl });
  return authorization;
}

export async function verifyCurrentDatabase(
  executor: ParameterizedQueryExecutor,
  expectedDatabaseName: string,
): Promise<void> {
  const result = await executor.query<CurrentDatabaseRow>(
    "SELECT current_database() AS current_database",
    [],
  );
  const currentDatabase = result.rows[0]?.current_database;

  if (typeof currentDatabase !== "string" || currentDatabase !== expectedDatabaseName) {
    throw new UnsafeTestDatabaseError(
      `Current database does not match the authorized target: ${expectedDatabaseName}`,
    );
  }
}

function isMissingDatabaseError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as PostgreSqlError).code === "3D000";
}

async function dropIsolatedDatabase(
  maintenancePool: Pool,
  databaseName: string,
  quotedDatabaseName: string,
): Promise<void> {
  if (!SAFE_ISOLATED_DATABASE_NAME.test(databaseName)) {
    throw new UnsafeTestDatabaseError("Refusing to drop a non-isolated test database");
  }

  const maintenanceClient = await maintenancePool.connect();

  try {
    const executor: ParameterizedQueryExecutor = {
      query<Row extends QueryResultRow>(
        text: string,
        parameters: readonly unknown[],
      ): Promise<QueryResult<Row>> {
        return maintenanceClient.query<Row>(text, [...parameters]);
      },
    };
    await verifyCurrentDatabase(executor, "postgres");
    try {
      await maintenanceClient.query(`DROP DATABASE IF EXISTS ${quotedDatabaseName}`);
    } catch (error: unknown) {
      if (!isMissingDatabaseError(error)) {
        throw error;
      }
    }
  } finally {
    maintenanceClient.release();
  }
}

export async function createIsolatedTestDatabase(
  options: IsolatedTestDatabaseOptions,
): Promise<IsolatedTestDatabase> {
  const details = authorizationDetails(options.authorization);
  const baseUrl = parsePostgresUrl(details.databaseUrl);
  const baseDatabaseName = databaseNameFromUrl(baseUrl);
  assertSafeBaseTestDatabaseName(baseDatabaseName);

  const databaseName = `${baseDatabaseName}_vitest_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const quotedDatabaseName = quoteGeneratedDatabaseName(databaseName);
  const maintenanceUrl = new URL(baseUrl);
  maintenanceUrl.pathname = "/postgres";
  const maintenanceDatabaseName = databaseNameFromUrl(maintenanceUrl);
  const maintenancePool = new Pool({ connectionString: maintenanceUrl.toString(), max: 1 });

  let client: DatabaseClient | undefined;
  let databaseCreated = false;

  try {
    const maintenanceClient = await maintenancePool.connect();

    try {
      const executor: ParameterizedQueryExecutor = {
        query<Row extends QueryResultRow>(
          text: string,
          parameters: readonly unknown[],
        ): Promise<QueryResult<Row>> {
          return maintenanceClient.query<Row>(text, [...parameters]);
        },
      };
      await verifyCurrentDatabase(executor, maintenanceDatabaseName);
      await maintenanceClient.query(`CREATE DATABASE ${quotedDatabaseName}`);
      databaseCreated = true;
    } finally {
      maintenanceClient.release();
    }

    const isolatedUrl = new URL(baseUrl);
    isolatedUrl.pathname = `/${databaseName}`;
    client = createDatabaseClient({ databaseUrl: isolatedUrl.toString() });
    await verifyCurrentDatabase(client, databaseName);
    await applyMigrations({ database: client.db, migrationsFolder: options.migrationsFolder });
  } catch (primaryError: unknown) {
    const cleanupErrors: unknown[] = [];

    if (client !== undefined) {
      try {
        await client.close();
      } catch (cleanupError: unknown) {
        cleanupErrors.push(cleanupError);
      }
    }

    if (databaseCreated) {
      try {
        await dropIsolatedDatabase(maintenancePool, databaseName, quotedDatabaseName);
      } catch (cleanupError: unknown) {
        cleanupErrors.push(cleanupError);
      }
    }

    try {
      await maintenancePool.end();
    } catch (cleanupError: unknown) {
      cleanupErrors.push(cleanupError);
    }

    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [primaryError, ...cleanupErrors],
        "Failed to create isolated test database and one or more cleanup stages also failed",
        { cause: primaryError },
      );
    }

    throw primaryError;
  }

  const readyClient = client;
  let clientClosed = false;
  let databaseDestroyed = false;
  let closePromise: Promise<void> | undefined;
  let destroyPromise: Promise<void> | undefined;
  const database: IsolatedTestDatabase = Object.freeze({
    [isolatedDatabaseBrand]: true as const,
    client: readyClient,
    databaseName,
    close(): Promise<void> {
      assertFactoryCreatedDatabase(database);

      if (clientClosed) {
        return Promise.resolve();
      }

      closePromise ??= Promise.resolve()
        .then(() => readyClient.close())
        .then(() => {
          clientClosed = true;
        });

      return closePromise;
    },
    destroy(): Promise<void> {
      assertFactoryCreatedDatabase(database);

      if (!clientClosed) {
        return Promise.reject(
          new UnsafeTestDatabaseError(
            "Isolated test database client must be closed before database destruction",
          ),
        );
      }

      if (databaseDestroyed) {
        return Promise.resolve();
      }

      if (destroyPromise === undefined) {
        destroyPromise = (async (): Promise<void> => {
          try {
            await dropIsolatedDatabase(maintenancePool, databaseName, quotedDatabaseName);
          } finally {
            await maintenancePool.end();
          }

          databaseDestroyed = true;
        })();
      }

      return destroyPromise;
    },
  });
  isolatedDatabases.add(database);
  return database;
}

export async function insertChallengeCheckoutFixture(
  database: IsolatedTestDatabase,
  input: ChallengeCheckoutFixtureInput,
): Promise<string> {
  assertFactoryCreatedDatabase(database);
  const checkoutId = input.checkoutId ?? randomUUID();
  const discountAmount = input.unitDiscountAmount ?? "0.00000000";
  const status = input.status ?? "COMPLETED";
  const completedAt =
    input.completedAt === undefined
      ? status === "COMPLETED"
        ? input.createdAt
        : null
      : input.completedAt;
  await database.client.query(
    `INSERT INTO challenge_checkouts
       (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
        unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
        total_discount_amount,total_final_amount,currency,code_application_type,status,
        idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,$5::jsonb,1,$6,$7,$8,$6,$7,$8,'USD',$9,$10,$11,$12,$13,$13,$14,0)`,
    [
      checkoutId,
      randomUUID(),
      input.userId,
      input.challengeProductId,
      JSON.stringify(input.productSnapshot),
      input.unitBaseAmount,
      discountAmount,
      input.unitFinalAmount,
      input.codeApplicationType ?? "NONE",
      status,
      `fixture:${checkoutId}`,
      checkoutId.replaceAll("-", ""),
      input.createdAt,
      completedAt,
    ],
  );
  return checkoutId;
}

/** Synthetic trading-profit fixture, never ordinary development data or business-method proof.
 * Uses the real evidence protocol without disabling its triggers or constraints.
 */
export async function queryBalanceFixture<Row extends QueryResultRow>(
  database: IsolatedTestDatabase,
  accountId: string,
  text: string,
  parameters: readonly unknown[],
): Promise<QueryResult<Row>> {
  assertFactoryCreatedDatabase(database);
  return withTransaction(database.client.pool, async (transaction) => {
    await setBalanceMutationSource(transaction, {
      tradingAccountId: accountId,
      sourceType: "TRADE_SETTLEMENT",
      sourceEventId: randomUUID(),
    });
    return transaction.query<Row>(text, parameters);
  });
}

/** DDL-controlled fake database wall clock, only on factory-created test databases.
 * Production SQL never reads a caller-set GUC or application timestamp as its clock.
 */
export async function setDatabaseRiskClock(
  database: IsolatedTestDatabase,
  instant: Date,
): Promise<void> {
  assertFactoryCreatedDatabase(database);
  const iso = instant.toISOString();
  await database.client.query(
    `CREATE OR REPLACE FUNCTION public.pipzora_risk_now() RETURNS timestamptz
    LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT '${iso}'::timestamptz $$`,
    [],
  );
}

export async function resetDatabaseTables(database: IsolatedTestDatabase): Promise<void> {
  assertFactoryCreatedDatabase(database);

  const client = await database.client.pool.connect();

  try {
    const executor: ParameterizedQueryExecutor = {
      query<Row extends QueryResultRow>(
        text: string,
        parameters: readonly unknown[],
      ): Promise<QueryResult<Row>> {
        return client.query<Row>(text, [...parameters]);
      },
    };
    await verifyCurrentDatabase(executor, database.databaseName);
    await client.query(
      `TRUNCATE TABLE
         competition_audit_events,
         competition_badges,
         competition_certificates,
         competition_corrections,
         competition_disqualifications,
         competition_entries,
         competition_operations,
         competition_prize_awards,
         competition_rank_projections,
         competition_reconciliation_issues,
         competition_reward_definitions,
         competition_rule_versions,
         competitions,
         balance_adjustments,
         ledger_entries,
         affiliate_commissions,
         affiliate_attributions,
         affiliate_codes,
         affiliate_profiles,
         coupon_redemptions,
         coupon_account_sizes,
         coupon_challenge_types,
         coupons,
         payout_status_events,
         payout_provider_transfers,
         payout_reviews,
         refunds,
         payment_mismatch_reviews,
         payment_events,
         payments,
         challenge_reset_orders,
         payout_requests,
         ledger_transactions,
         funded_resets,
         scaling_reviews,
         scaling_target_operations,
         scaling_cycles,
         scaling_generations,
         scaling_progress,
         funded_account_instances,
         funded_mode_selections,
         funded_accounts,
         kyc_document_access_tokens,
         kyc_reviews,
         kyc_documents,
         kyc_submissions,
         kyc_cases,
         challenge_review_requests,
         challenge_reviews,
         rule_audit_history,
         support_escalations,
         support_messages,
         ticket_assignments,
         ticket_status_events,
         support_tickets,
         support_agent_permissions,
         support_credentials,
         support_sessions,
         security_events,
         support_agents,
         support_teams,
         admin_credentials,
         admin_sessions,
         admin_totp_recovery_codes,
         admin_identities,
         email_verification_tokens,
         password_reset_tokens,
         news_rule_events,
         news_symbol_mappings,
         risk_warnings,
         risk_breaches,
         economic_events,
         challenge_daily_profit,
         challenge_idea_position_evidence,
         challenge_trading_ideas,
         challenge_profit_aggregates,
         challenge_scalping_aggregates,
         risk_boundary_quotes,
         daily_risk_states,
         risk_boundary_captures,
         account_day_authorities,
         drawdown_states,
         account_events,
         balance_mutations,
         challenge_phase_attempts,
         trade_executions,
         orders,
         positions,
         trading_accounts,
         challenge_phases,
         challenges,
         challenge_order_items,
         challenge_checkout_items,
         challenge_inventory_reservation_items,
         challenge_inventory_reservations,
         challenge_inventory_windows,
         challenge_orders,
         challenge_checkouts,
         challenge_products,
         challenge_model_phase_rules,
         challenge_model_rule_versions,
         challenge_models,
         trader_credentials,
         trader_profiles,
         trader_sessions,
         users,
         display_id_counters,
         idempotency_records,
         outbox_messages,
         platform_limits CASCADE`,
    );
    await client.query(
      `INSERT INTO platform_limits
         (id, max_active_challenges_per_user, max_funded_accounts_per_user,
          updated_by_admin_id, updated_at, version)
       VALUES (1, 10, 10, NULL, CURRENT_TIMESTAMP, 0)`,
    );
    // TRUNCATE ... CASCADE removes this singleton through its Admin foreign keys.
    await client.query(
      `INSERT INTO global_order_halt (id,halted,changed_at)
       VALUES (1,false,CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE
         SET halted=false,changed_at=EXCLUDED.changed_at,changed_by_admin_id=NULL,
             break_glass_id=NULL,reason=NULL,last_idempotency_key=NULL`,
    );
  } finally {
    client.release();
  }
}
