import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createDatabaseClient } from "../client/index.js";
import { applyMigrations } from "../migrations/migrate.js";
import { setBalanceMutationSource } from "../operations/balance-mutation-source.js";
import { withTransaction } from "../transactions/index.js";
import type { DatabaseTransaction } from "../transactions/index.js";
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
  // Optional evidence retention affects only databases generated by this factory.
  // Ordinary test cleanup keeps its existing behavior when the opt-in is absent.
  const retainDatabase = process.env["PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES"] === "true";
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

    if (databaseCreated && !retainDatabase) {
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
            if (!retainDatabase) {
              await dropIsolatedDatabase(maintenancePool, databaseName, quotedDatabaseName);
            }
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

/** Migration 0068 fixture seam: runs `operation` in one transaction with
 * `propfirm.legacy_history_fixture = 'on'` (transaction-local `set_config`), so a test may seed a
 * legacy-shaped (Monday-calendar) billing row that the seal otherwise refuses. Only a database
 * created by the isolated factory (name ending `_test_vitest_<16 hex>`) honours the setting; the
 * database function also re-checks the name. Use it only for history, adoption and legacy-shape
 * tests; every other test seeds the rolling shape. Pass a factory database to open the transaction,
 * or an already open transaction (the setting then lasts until that transaction ends). */
export async function withLegacyHistoryFixture<Result>(
  target: IsolatedTestDatabase | DatabaseTransaction,
  operation: (transaction: DatabaseTransaction) => Promise<Result>,
): Promise<Result> {
  const run = async (transaction: DatabaseTransaction): Promise<Result> => {
    await transaction.query("SELECT set_config('propfirm.legacy_history_fixture','on',true)", []);
    return operation(transaction);
  };
  if ("client" in target) {
    assertFactoryCreatedDatabase(target);
    return withTransaction(target.client.pool, run);
  }
  return run(target);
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
    `CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz
    LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT '${iso}'::timestamptz $$`,
    [],
  );
}

/** Retained for existing callers. The manual-news authority (migration 0044) has no provider
 * freshness record, so an empty calendar needs no seeded evidence and this is a no-op. */
export function seedVerifiedCalendarFixture(
  database: IsolatedTestDatabase,
  at?: Date,
): Promise<void> {
  assertFactoryCreatedDatabase(database);
  void at;
  return Promise.resolve();
}

/** Explicit synthetic subscription/session evidence for legacy financial tests.
 * Factory database only; preserves account balances, journals and purchased risk
 * snapshots. Tests still exercise the production entitlement implementation. */
export async function seedWeeklyTradingFixture(
  database: IsolatedTestDatabase,
  accountId: string,
  at: Date,
  symbols: readonly string[] = ["EURUSD", "GBPUSD", "NAS100"],
): Promise<string> {
  assertFactoryCreatedDatabase(database);
  const account = (
    await database.client.query<{
      user_id: string;
      purpose: string;
      public_account_id: string;
      starting_balance: string;
    }>(
      "SELECT user_id,purpose,public_account_id,starting_balance FROM trading_accounts WHERE id=$1",
      [accountId],
    )
  ).rows[0]!;
  const midnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const start = new Date(midnight - ((at.getUTCDay() + 6) % 7) * 86400000),
    end = new Date(start.getTime() + 7 * 86400000);
  let challenge = (
    await database.client.query<{ id: string }>(
      "SELECT p.challenge_id AS id FROM challenge_phases p JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE a.trading_account_id=$1",
      [accountId],
    )
  ).rows[0]?.id;
  const funded = (
    await database.client.query<{ id: string }>(
      "SELECT funded_account_id AS id FROM funded_account_instances WHERE trading_account_id=$1",
      [accountId],
    )
  ).rows[0]?.id;
  let product = (
    await database.client.query<{ id: string; base_price: string; account_size: string }>(
      "SELECT id,base_price,account_size FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=100000 AND status='ACTIVE' LIMIT 1",
      [],
    )
  ).rows[0]!;
  if (!product) {
    const id = randomUUID();
    product = { id, base_price: "49.00000000", account_size: "100000.00000000" };
    await database.client.query(
      "INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at) VALUES($1::uuid,1,'ONE_STEP',100000,49,'USD','ACTIVE','WEEKLY',$2,$2)",
      [id, at],
    );
  }
  const checkout = await insertChallengeCheckoutFixture(database, {
    userId: account.user_id,
    challengeProductId: product.id,
    productSnapshot: { fixture: "weekly-entitlement" },
    unitBaseAmount: product.base_price,
    unitFinalAmount: product.base_price,
    createdAt: at,
  });
  if (!challenge && !funded && account.purpose === "CHALLENGE") {
    const order = randomUUID(),
      phase = randomUUID();
    challenge = randomUUID();
    await database.client.query(
      `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at) VALUES($1::uuid,$1::text,$2,$3,$4,'{}',$5,$5,'USD','NONE','COMPLETED',$6,$6)`,
      [order, checkout, account.user_id, product.id, product.base_price, at],
    );
    await database.client.query(
      `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at) VALUES($1::uuid,$2,$3,'ONE_STEP',$4,1,1,'ACTIVE',$5)`,
      [challenge, account.user_id, order, account.starting_balance, at],
    );
    await database.client.query(
      `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at) SELECT $1::uuid,$2::uuid,1,rule_snapshot,12,'PENDING',$3::timestamptz FROM trading_accounts WHERE id=$4`,
      [phase, challenge, at, accountId],
    );
    await database.client.query(
      `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,status,created_at) VALUES($1::uuid,$2,1,$3,$4,1,'PENDING',$5)`,
      [randomUUID(), phase, accountId, account.public_account_id, at],
    );
  }
  await database.client.query(
    "INSERT INTO challenge_profit_aggregates(challenge_phase_attempt_id,updated_at) SELECT id,$2 FROM challenge_phase_attempts WHERE trading_account_id=$1 ON CONFLICT DO NOTHING",
    [accountId, at],
  );
  await database.client.query(
    "INSERT INTO challenge_scalping_aggregates(challenge_phase_attempt_id,updated_at) SELECT id,$2 FROM challenge_phase_attempts WHERE trading_account_id=$1 ON CONFLICT DO NOTHING",
    [accountId, at],
  );
  const id = randomUUID(),
    obligation = randomUUID(),
    payment = randomUUID();
  // Explicitly legacy-shaped (Monday-calendar) history: seeded through the migration 0068 seam.
  await withLegacyHistoryFixture(database, async (tx) => {
    await tx.query(
      `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,evaluation_challenge_id,funded_account_id,account_size,weekly_fee,unlock_fee,renewal_anchor,paid_through,billing_state,created_at,updated_at) VALUES($1::uuid,$2,$3,$4,$5,$6,$7,$7::numeric*3,$8,$9,'PAID',$10,$10)`,
      [
        id,
        account.user_id,
        checkout,
        challenge ?? null,
        funded ?? null,
        product.account_size,
        product.base_price,
        start,
        end,
        at,
      ],
    );
    await tx.query(
      `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at) VALUES($1::uuid,$2,'SUBSCRIPTION_PURCHASE',$3,$4,$3,$5,$5,'DUE',$1::text,$6,$6)`,
      [obligation, id, start, end, product.base_price, at],
    );
    await tx.query(
      `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,network,status,provider,created_at,updated_at) VALUES($1::uuid,$1::text,$1::text,$2,'SUBSCRIPTION_PURCHASE',$3,$4,'CRYPTO','PLISIO_HOSTED','CONFIRMED','PLISIO',$5,$5)`,
      [payment, account.user_id, checkout, obligation, at],
    );
    await tx.query(
      `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1::uuid,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), id, obligation, payment, start, end, at],
    );
    await tx.query(
      "UPDATE billing_obligations SET state='SETTLED',settled_at=$2,settlement_identifier=$1::text WHERE id=$1",
      [obligation, at],
    );
  });
  for (const symbol of symbols) {
    const close = new Date(start.getTime() + 5 * 86400000 - 3600000);
    const document = {
      symbol,
      timeZone: "UTC",
      authority: "ISOLATED TEST FIXTURE",
      reference: "Synthetic dated session, never an operational schedule",
      approvedBy: "TEST_ONLY",
      verifiedAt: start.toISOString(),
      validFrom: start.toISOString(),
      validUntil: end.toISOString(),
      suspended: false,
      sessions: [
        { opensAt: start.toISOString(), closesAt: close.toISOString(), fridayClose: true },
      ],
    };
    await database.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1::uuid,$2,$3::jsonb,$4)",
      [randomUUID(), symbol, JSON.stringify(document), start],
    );
  }
  return id;
}

/** Test-only durable funded carryover, preserving the account's balance/rules/journal. */
export async function promoteWeeklyTradingFixtureToFunded(
  database: IsolatedTestDatabase,
  accountId: string,
  at: Date,
): Promise<void> {
  assertFactoryCreatedDatabase(database);
  const source = (
    await database.client.query<{ id: string; user_id: string; evaluation_challenge_id: string }>(
      `SELECT s.id,s.user_id,s.evaluation_challenge_id FROM weekly_subscriptions s
       JOIN challenge_phases p ON p.challenge_id=s.evaluation_challenge_id
       JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE a.trading_account_id=$1`,
      [accountId],
    )
  ).rows[0];
  if (!source) throw new Error("Paid weekly evaluation fixture is required");
  const funded = randomUUID();
  await database.client.query(
    `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,activated_at,created_at,updated_at)
     SELECT $1::uuid,$2::uuid,$3::uuid,$1::text,(SELECT COALESCE(max(public_number),0)+1 FROM funded_accounts),'UNIVERSAL',starting_balance,starting_balance,'ACTIVE',$4,$4,$4 FROM trading_accounts WHERE id=$5`,
    [funded, source.user_id, source.evaluation_challenge_id, at, accountId],
  );
  await database.client.query(
    "INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES($1,$2,$3,1,'ACTIVE',$4)",
    [randomUUID(), funded, accountId, at],
  );
  await database.client.query("UPDATE trading_accounts SET purpose='FUNDED' WHERE id=$1", [
    accountId,
  ]);
  await database.client.query("UPDATE weekly_subscriptions SET funded_account_id=$2 WHERE id=$1", [
    source.id,
    funded,
  ]);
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
    const manualTables = (
      await client.query<{ present: boolean }>(
        "SELECT to_regclass('public.manual_news_weeks') IS NOT NULL AS present",
      )
    ).rows[0]?.present
      ? "manual_news_audit,manual_news_publications,manual_news_weeks,"
      : "";
    // Historical-checkpoint databases (before 0048) have no risk-hold tables.
    const riskHoldTables = (
      await client.query<{ present: boolean }>(
        "SELECT to_regclass('public.account_risk_holds') IS NOT NULL AS present",
      )
    ).rows[0]?.present
      ? "account_risk_holds,engine_risk_continuity_epochs,"
      : "";
    // Historical-checkpoint databases (before 0053) have no fraud scan cursor table.
    const fraudScanTables = (
      await client.query<{ present: boolean }>(
        "SELECT to_regclass('public.fraud_scan_state') IS NOT NULL AS present",
      )
    ).rows[0]?.present
      ? "fraud_scan_state,"
      : "";
    // Phase 6 (0060): the boundary-day release trail refuses TRUNCATE and is reached through the
    // CASCADE below, so its statement guard is paused for the reset of this disposable database.
    const boundaryReleases =
      (
        await client.query<{ present: boolean }>(
          "SELECT to_regclass('public.account_day_boundary_releases') IS NOT NULL AS present",
        )
      ).rows[0]?.present === true;
    // Phase 6 (0064): equity witnesses are not reached by the CASCADE.
    const witnessTables = (
      await client.query<{ present: boolean }>(
        "SELECT to_regclass('public.evaluation_equity_witnesses') IS NOT NULL AS present",
      )
    ).rows[0]?.present
      ? "evaluation_equity_witnesses,"
      : "";
    // Phase 9 (0066): the legacy billing disposition trail is append-only and is reached through the CASCADE
    // below; the owner generation row has no foreign key, is final once LIVE, and is returned to its seeded
    // PREPARING state. Both guards are paused only for this disposable-database reset.
    const authorityTables =
      (
        await client.query<{ present: boolean }>(
          "SELECT to_regclass('public.lifecycle_authority_state') IS NOT NULL AS present",
        )
      ).rows[0]?.present === true;
    if (boundaryReleases) {
      await client.query(
        "ALTER TABLE account_day_boundary_releases DISABLE TRIGGER account_day_boundary_releases_no_truncate",
      );
    }
    if (authorityTables) {
      await client.query(
        "ALTER TABLE legacy_billing_dispositions DISABLE TRIGGER legacy_billing_dispositions_no_truncate",
      );
      await client.query(
        "ALTER TABLE lifecycle_authority_state DISABLE TRIGGER lifecycle_authority_state_guard",
      );
    }
    try {
      await client.query(
        `TRUNCATE TABLE
         ${manualTables}
         ${witnessTables}
         funded_news_attempts,
         funded_news_intents,
         funded_news_restrictions,
         economic_event_revisions,
         calendar_authority,
         calendar_sync_runs,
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
         ${riskHoldTables}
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
         ${fraudScanTables}
         platform_limits CASCADE`,
      );
      if (authorityTables) {
        await client.query(
          `UPDATE lifecycle_authority_state
              SET generation = 0, phase = 'PREPARING', manifest_sha256 = NULL, watermark = NULL,
                  frozen_at = NULL, switched_at = NULL, version = 0, updated_at = clock_timestamp()
            WHERE singleton`,
        );
      }
    } finally {
      if (authorityTables) {
        await client.query(
          "ALTER TABLE lifecycle_authority_state ENABLE TRIGGER lifecycle_authority_state_guard",
        );
        await client.query(
          "ALTER TABLE legacy_billing_dispositions ENABLE TRIGGER legacy_billing_dispositions_no_truncate",
        );
      }
      if (boundaryReleases) {
        await client.query(
          "ALTER TABLE account_day_boundary_releases ENABLE TRIGGER account_day_boundary_releases_no_truncate",
        );
      }
    }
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
