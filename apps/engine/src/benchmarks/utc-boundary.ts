/** Disposable PostgreSQL benchmark only. No production URL, clock or accounts. */
import { cpus, totalmem } from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
} from "@propfirm/database/test-utils";
import { PostgresUtcRiskBoundary } from "../modules/risk/infrastructure/postgres-utc-risk-boundary.js";
import { PostgresOrderPersistence } from "../modules/orders/infrastructure/postgres-order-persistence.js";
import { PostgresEngineHydrationRepository } from "../modules/runtime/infrastructure/postgres-engine-hydration.js";

const config = loadDatabaseToolingConfig();
const count = Number(process.env["BENCHMARK_ACCOUNTS"] ?? 2000);
// PF-03: the scale target is 20,000 accounts.
if (!Number.isInteger(count) || count < 10 || count > 20000)
  throw new Error("BENCHMARK_ACCOUNTS must be 10..20000");
const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] ??
  null;
const concurrencies = (process.env["BENCHMARK_CONCURRENCIES"] ?? "1,4").split(",").map(Number);
if (concurrencies.some((value) => !Number.isInteger(value) || value < 1 || value > 32))
  throw new Error("Invalid benchmark concurrency");
function ingressError(error: unknown): string {
  for (let depth = 0; depth < 5; depth++) {
    if (!(error instanceof Error)) break;
    if (error.message.includes("ACCOUNT_DAY_FENCED")) return "EXPECTED_ACCOUNT_DAY_FENCED";
    if ("code" in error && typeof error.code === "string") return error.code;
    if ("cause" in error) error = error.cause;
    else break;
  }
  return "UNCLASSIFIED";
}
for (const concurrency of concurrencies) {
  const db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(config),
    migrationsFolder: fileURLToPath(
      new URL("../../../../packages/database/src/migrations", import.meta.url),
    ),
  });
  const url = new URL(config.databaseUrl);
  url.pathname = "/" + db.databaseName;
  const client = createDatabaseClient({
    databaseUrl: url.toString(),
    pool: { max: 8, connectionTimeoutMillis: 3000 },
  });
  let running = false;
  const ingress: Promise<void>[] = [];
  try {
    await setDatabaseRiskClock(db, new Date("2026-10-15T12:00:00Z"));
    const user = randomUUID();
    await client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,998000,'benchmark@isolated.test','benchmark@isolated.test','ACTIVE',now(),now())",
      [user],
    );
    const accounts = await client.query<{ id: string }>(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
      SELECT gen_random_uuid(),$1,gen_random_uuid()::text,'CHALLENGE','USD',10000,10000,10000,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4"}',1,'2026-10-15T12:00Z','2026-10-15T12:00Z' FROM generate_series(1,$2::int) RETURNING id`,
      [user, count],
    );
    await client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at,version) SELECT id,'TRAILING_BALANCE',10000,9600,4,'2026-10-15T12:00Z',0 FROM trading_accounts`,
      [],
    );
    // Order ingress competes for the same account locks. Paid entitlement is a separate
    // fixture: competition accounts use the canonical session gate without billing.
    await client.query(
      "UPDATE trading_accounts SET purpose='COMPETITION' WHERE id=ANY($1::uuid[])",
      [accounts.rows.slice(0, 4).map((a) => a.id)],
    );
    const schedule = {
      symbol: "EURUSD",
      timeZone: "UTC",
      authority: "ISOLATED BENCHMARK ONLY",
      reference: "Synthetic fixture never operational",
      approvedBy: "TEST_ONLY",
      verifiedAt: "2026-10-12T00:00:00Z",
      validFrom: "2026-10-12T00:00:00Z",
      validUntil: "2026-10-19T00:00:00Z",
      suspended: false,
      sessions: [
        { opensAt: "2026-10-12T00:00:00Z", closesAt: "2026-10-16T22:00:00Z", fridayClose: true },
      ],
    };
    await client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(schedule), schedule.verifiedAt],
    );
    const service = new PostgresUtcRiskBoundary(client, () => true, concurrency);
    const provisioningStart = performance.now();
    await service.recover();
    const provisioningMs = performance.now() - provisioningStart;
    // PF-03: a steady mid-day full pass (first tick of a day, restart, failed-pass retry).
    const middayStart = performance.now();
    await service.recover();
    const middayMs = performance.now() - middayStart;
    const hydrationStart = performance.now();
    const hydrated = await new PostgresEngineHydrationRepository(client).load();
    const hydrationMs = performance.now() - hydrationStart;
    await setDatabaseRiskClock(db, new Date("2026-10-15T23:58:01Z"));
    const freezeStart = performance.now();
    await service.recover();
    const freezeMs = performance.now() - freezeStart;
    await setDatabaseRiskClock(db, new Date("2026-10-16T00:00:05Z"));
    running = true;
    const orderMs: number[] = [],
      acquireMs: number[] = [],
      errors: Record<string, number> = {};
    let accepted = 0,
      peakWaiting = 0;
    const orders = new PostgresOrderPersistence(client);
    for (const account of accounts.rows.slice(0, 4))
      ingress.push(
        (async () => {
          while (running) {
            const queued = performance.now();
            const connection = await client.pool.connect();
            acquireMs.push(performance.now() - queued);
            connection.release();
            const start = performance.now();
            try {
              await orders.createOrReplay({
                id: randomUUID(),
                command: {
                  accountId: account.id,
                  clientCommandId: randomUUID(),
                  orderType: "LIMIT",
                  side: "BUY",
                  symbol: "EURUSD",
                  requestedVolume: "0.01",
                  requestedPrice: "1.1",
                  stopLoss: null,
                  takeProfit: null,
                },
                expectedAccountVersion: 0n,
                status: "PENDING",
                createdAt: new Date("2026-10-16T00:00:05Z"),
              });
              accepted++;
            } catch (error: unknown) {
              const code = ingressError(error);
              errors[code] = (errors[code] ?? 0) + 1;
            }
            orderMs.push(performance.now() - start);
            peakWaiting = Math.max(peakWaiting, client.pool.waitingCount);
            await new Promise((resolve) => setTimeout(resolve, 2));
          }
        })(),
      );
    const start = performance.now();
    await service.recover();
    const recoverMs = performance.now() - start;
    running = false;
    await Promise.all(ingress);
    const evidence = await client.query(
      "SELECT (SELECT count(*)::int FROM risk_boundary_captures) AS captures,(SELECT count(*)::int FROM account_day_authorities WHERE status='OPEN' AND effective_day='2026-10-16') AS open",
      [],
    );
    const limits = await client.query(
      "SELECT version(),current_setting('max_connections') AS max_connections,current_setting('shared_buffers') AS shared_buffers",
      [],
    );
    console.info(
      JSON.stringify({
        event: "UTC_BENCHMARK_RESULT",
        accounts: count,
        concurrency: service.concurrency,
        poolMax: 8,
        provisioningMs,
        middayMs,
        hydrationMs,
        hydratedAccounts: hydrated.accounts.length,
        freezeMs,
        recoverMs,
        evidence: evidence.rows[0],
        ingress: {
          accepted,
          errors,
          attempts: orderMs.length,
          p50Ms: percentile(orderMs, 0.5),
          p95Ms: percentile(orderMs, 0.95),
          maxMs: Math.max(...orderMs),
          acquisitionProbeP95Ms: percentile(acquireMs, 0.95),
          peakWaiting,
        },
        hardware: {
          cpu: cpus()[0]?.model,
          logicalCpus: cpus().length,
          memoryBytes: totalmem(),
          node: process.version,
        },
        database: limits.rows[0],
      }),
    );
  } finally {
    running = false;
    await Promise.allSettled(ingress);
    await client.close();
    await db.close();
    await db.destroy();
  }
}
