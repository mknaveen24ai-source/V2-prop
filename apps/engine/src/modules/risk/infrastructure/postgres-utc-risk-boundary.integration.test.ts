import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  setBalanceMutationSource,
  withTransaction,
  type DatabaseTransaction,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PostgresUtcRiskBoundary } from "./postgres-utc-risk-boundary.js";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../runtime/infrastructure/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { PostgresExecutionPersistence } from "../../orders/infrastructure/postgres-execution-persistence.js";
import {
  PostgresPositionClosePersistence,
  type PositionCloseInput,
} from "../../orders/infrastructure/postgres-position-close-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { PositionCloseService } from "../../orders/application/position-close-service.js";
import type { PersistOpeningExecutionInput } from "../../orders/application/ports.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const INITIAL = new Date("2026-10-09T12:00:00.000Z");
const FREEZE = new Date("2026-10-09T23:58:01.000Z");
const MIDNIGHT = new Date("2026-10-10T00:00:00.000Z");
const AFTER = new Date("2026-10-10T00:00:05.000Z");

describe("P0-RISK-002D authoritative UTC fences and recovery against PostgreSQL", () => {
  let db: IsolatedTestDatabase;
  let service: PostgresUtcRiskBoundary;
  let now = INITIAL;
  let userNumber = 100000;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);
  beforeEach(async () => {
    await resetDatabaseTables(db);
    now = INITIAL;
    await setDatabaseRiskClock(db, now);
    service = new PostgresUtcRiskBoundary(db.client);
  });
  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  }, 30_000);

  async function clock(instant: Date) {
    now = instant;
    await setDatabaseRiskClock(db, instant);
  }
  async function seed(
    purpose: "CHALLENGE" | "FUNDED" | "COMPETITION" = "CHALLENGE",
    dailyReferenceMode?: "EOD_CLOSED_BALANCE" | "EOD_EQUITY",
    options: { recover?: boolean } = {},
  ) {
    const user = randomUUID(),
      id = randomUUID();
    await db.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
      VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
      [user, `${user}@risk.test`, now, ++userNumber],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
      equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
      VALUES($1,$2,$3,$4,'USD',10000,10000,10000,0,0,0,'ACTIVE',$5::jsonb,1,$6,$6,$6)`,
      [
        id,
        user,
        `PF-${id}`,
        purpose,
        JSON.stringify({
          ...(purpose === "FUNDED" ? {} : { dailyLossPercent: "2.00000000" }),
          ...(dailyReferenceMode === undefined ? {} : { dailyReferenceMode }),
          overallLossPercent: purpose === "FUNDED" ? "2.00000000" : "4.00000000",
        }),
        now,
      ],
    );
    await db.client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,updated_at,version)
      VALUES($1,$2,$3,$4,$5,$6,$7,0)`,
      [
        id,
        purpose === "CHALLENGE" ? "TRAILING_BALANCE" : "STATIC",
        purpose === "CHALLENGE" ? "10000" : null,
        purpose === "CHALLENGE" ? null : "10000",
        purpose === "CHALLENGE" ? "9600" : "9800",
        purpose === "CHALLENGE" ? "4" : "2",
        now,
      ],
    );
    if (purpose === "FUNDED") {
      // Link the immutable original principal just as production hydration requires.
      const checkout = randomUUID(),
        order = randomUUID(),
        challenge = randomUUID(),
        funded = randomUUID();
      const product = randomUUID();
      await db.client.query(
        `INSERT INTO challenge_products
        (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
        VALUES($1,1,'ONE_STEP',10000,10,'USD','RETIRED',$2,$2)`,
        [product, now],
      );
      await db.client.query(
        `INSERT INTO challenge_checkouts
        (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,
         total_base_amount,total_discount_amount,total_final_amount,currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
        VALUES($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
        [checkout, randomUUID(), user, product, randomUUID(), randomUUID(), now],
      );
      await db.client.query(
        `INSERT INTO challenge_orders
        (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at,version)
        VALUES($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
        [order, randomUUID(), checkout, user, product, now],
      );
      await db.client.query(
        `INSERT INTO challenges
        (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
        VALUES($1,$2,$3,'ONE_STEP',10000,1,1,'PASSED',$4,$4,1)`,
        [challenge, user, order, now],
      );
      await db.client.query(
        `INSERT INTO funded_accounts
        (id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,activated_at,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,'UNIVERSAL',10000,10000,'ACTIVE',$6,$6,$6)`,
        [funded, user, challenge, `FUNDED-${funded}`, ++userNumber, now],
      );
      await db.client.query(
        `INSERT INTO funded_account_instances
        (id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES($1,$2,$3,1,'ACTIVE',$4)`,
        [randomUUID(), funded, id, now],
      );
    }
    if (options.recover !== false) await service.recoverAccount(id);
    return id;
  }
  // PF-03: these four tests pin the per-account lane scheduler; batch size 1 is that path exactly.
  it("reconciles bounded concurrent accounts with independent committed witnesses and no duplicate captures", async () => {
    const ids = [];
    for (let n = 0; n < 8; n++) ids.push(await seed());
    service = new PostgresUtcRiskBoundary(db.client, () => true, 2, 1);
    const recover = service.recoverAccount.bind(service);
    let active = 0,
      peak = 0,
      started = 0;
    let release!: () => void;
    const paired = new Promise<void>((resolve) => {
      release = resolve;
    });
    service.recoverAccount = async (id) => {
      active++;
      peak = Math.max(active, peak);
      started++;
      if (started === 2) release();
      try {
        await paired;
        await recover(id);
      } finally {
        active--;
      }
    };
    await clock(FREEZE);
    await service.recover();
    expect(peak).toBe(2);
    expect(active).toBe(0);
    for (const id of ids) expect((await authority(id))["witnessed_at"]).not.toBeNull();
    await clock(AFTER);
    await service.recover();
    await service.recover();
    const counts = (
      await db.client.query<{ captures: number; states: number }>(
        `SELECT
      (SELECT count(*)::int FROM risk_boundary_captures) AS captures,
      (SELECT count(*)::int FROM daily_risk_states WHERE broker_trading_day='2026-10-10') AS states`,
        [],
      )
    ).rows[0]!;
    expect(counts).toEqual({ captures: 8, states: 8 });
    for (const id of ids) expect((await authority(id))["status"]).toBe("OPEN");
  });
  it("durably quarantines an individual lane failure while healthy concurrent accounts finish", async () => {
    const affected = await seed(),
      healthy = await seed();
    service = new PostgresUtcRiskBoundary(db.client, () => true, 2, 1);
    const recover = service.recoverAccount.bind(service);
    service.recoverAccount = async (id) => {
      if (id === affected) throw new Error("ISOLATED_FIXTURE_FAILURE");
      await recover(id);
    };
    await service.recover();
    expect((await authority(affected))["status"]).toBe("BLOCKED");
    expect((await authority(healthy))["status"]).toBe("OPEN");
    expect(service.diagnostics.isolatedFailures).toBe(1);
  });
  it("stops scheduling on a shared connection failure and drains all started lanes", async () => {
    for (let n = 0; n < 6; n++) await seed();
    service = new PostgresUtcRiskBoundary(db.client, () => true, 2, 1);
    let started = 0,
      active = 0;
    service.recoverAccount = () => {
      started++;
      active++;
      const failure = Promise.reject(Object.assign(new Error("DB unavailable"), { code: "08006" }));
      active--;
      return failure;
    };
    await expect(service.recover()).rejects.toThrow("UTC_BOUNDARY_BATCH_INCOMPLETE");
    expect(started).toBeLessThanOrEqual(2);
    expect(active).toBe(0);
    expect(service.diagnostics.failed).toBe(true);
  });
  it("cancels new lane work after ownership loss", async () => {
    for (let n = 0; n < 5; n++) await seed();
    let owned = true,
      started = 0;
    service = new PostgresUtcRiskBoundary(db.client, () => owned, 2, 1);
    service.recoverAccount = () => {
      started++;
      owned = false;
      return Promise.reject(new Error("owner lost"));
    };
    await expect(service.recover()).rejects.toThrow("UTC_BOUNDARY_BATCH_INCOMPLETE");
    expect(started).toBe(1);
  });
  async function mutate(
    tx: DatabaseTransaction,
    id: string,
    delta: string,
    type:
      | "TRADE_SETTLEMENT"
      | "ADMIN_BALANCE_ADJUSTMENT"
      | "FUNDED_PAYOUT"
      | "CHALLENGE_BREACH_FINALIZATION"
      | "COMPETITION_BREACH_FINALIZATION" = "TRADE_SETTLEMENT",
  ) {
    await setBalanceMutationSource(tx, {
      tradingAccountId: id,
      sourceType: type,
      sourceEventId: randomUUID(),
    });
    await tx.query(
      "UPDATE trading_accounts SET balance=balance+$2,equity_snapshot=equity_snapshot+$2 WHERE id=$1",
      [id, delta],
    );
  }
  async function authority(id: string) {
    return (
      await db.client.query(
        "SELECT *,effective_day::text,starting_day::text FROM account_day_authorities WHERE trading_account_id=$1",
        [id],
      )
    ).rows[0]!;
  }
  async function states(id: string) {
    return (
      await db.client.query<{
        broker_trading_day: string;
        reference_balance: string;
        reference_equity: string | null;
        daily_floor: string;
        provenance: string;
        balance_version: string | null;
        equity_evidence: string;
        quote_evidence: unknown;
        boundary_capture_id: string | null;
      }>(
        `SELECT broker_trading_day::text,reference_balance::text,reference_equity::text,daily_floor::text,
    provenance,balance_version::text,equity_evidence,quote_evidence,boundary_capture_id FROM daily_risk_states WHERE trading_account_id=$1 ORDER BY broker_trading_day`,
        [id],
      )
    ).rows;
  }
  async function freeze(id: string) {
    await clock(FREEZE);
    await service.recoverAccount(id);
    expect((await authority(id))["witnessed_at"]).toEqual(FREEZE);
  }
  async function counts(id: string) {
    return (
      await db.client.query<{ captures: number; states: number; outbox: number }>(
        `SELECT
    (SELECT count(*)::int FROM risk_boundary_captures WHERE trading_account_id=$1) AS captures,
    (SELECT count(*)::int FROM daily_risk_states WHERE trading_account_id=$1 AND provenance='UTC_FENCE_VERIFIED') AS states,
    (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=$1 AND event_type='DailyRiskRolledOver') AS outbox`,
        [id],
      )
    ).rows[0];
  }
  async function position(id: string, evidence = true) {
    await seedVerifiedCalendarFixture(db);
    const pid = randomUUID();
    await db.client.query(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
      VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
      [pid, id, now],
    );
    if (evidence)
      await db.client.query(
        `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at)
      VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)`,
        [randomUUID(), id, pid, now],
      );
    return pid;
  }
  async function quote(
    overrides: Partial<Parameters<PostgresUtcRiskBoundary["recordAcceptedBoundaryQuote"]>[0]> = {},
  ) {
    return service.recordAcceptedBoundaryQuote({
      symbol: "EURUSD",
      bid: "1.11",
      ask: "1.1101",
      providerTimestamp: MIDNIGHT.toISOString(),
      receivedTimestamp: MIDNIGHT.toISOString(),
      providerId: "test-provider",
      feedInstanceId: "test-feed",
      rawSymbol: "EURUSD",
      normalizedSequence: 1n,
      qualityFlags: [],
      ...overrides,
    });
  }
  function runtime() {
    return new EngineRuntime(
      randomUUID(),
      new PostgresEngineHydrationRepository(db.client),
      new PostgresSingleEngineOwnership(db.client),
      {
        start: () => Promise.resolve(),
        updateRequiredSymbols: () => undefined,
        isReady: () => true,
        reconcile: () => true,
        onStateChange: () => () => undefined,
        stopAccepting: () => undefined,
        stop: () => Promise.resolve(),
      },
      { now: () => now },
      service,
    );
  }

  it("provisions a truthful creation-day exception with version-zero flat evidence", async () => {
    const id = await seed();
    expect(await states(id)).toMatchObject([
      {
        provenance: "PROVISIONING_VERIFIED",
        balance_version: "0",
        equity_evidence: "VERIFIED_FLAT",
        reference_equity: "10000.00000000",
      },
    ]);
    expect(
      (
        await db.client.query("SELECT public.account_day_history_issue($1,'2026-10-09') AS issue", [
          id,
        ])
      ).rows[0],
    ).toEqual({ issue: null });
  });
  it("captures exactly midnight balance from a committed, separately witnessed freeze even when durable capture is five seconds late", async () => {
    const id = await seed();
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "150"));
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await states(id)).toMatchObject([
      { provenance: "PROVISIONING_VERIFIED" },
      {
        reference_balance: "10150.00000000",
        daily_floor: "9947.00000000",
        balance_version: "1",
        equity_evidence: "VERIFIED_FLAT",
      },
    ]);
    const b = (
      await db.client.query(
        "SELECT boundary_at,captured_at,witnessed_at,fence_transaction,witness_transaction FROM risk_boundary_captures WHERE trading_account_id=$1",
        [id],
      )
    ).rows[0]!;
    expect(b["boundary_at"]).toEqual(MIDNIGHT);
    expect(b["captured_at"]).toEqual(AFTER);
    expect(b["witnessed_at"]).toEqual(FREEZE);
    expect(b["fence_transaction"]).not.toEqual(b["witness_transaction"]);
    expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
  });
  it("rejects a same-transaction claimed commit witness", async () => {
    const id = await seed();
    await clock(FREEZE);
    await expect(
      withTransaction(db.client.pool, async (tx) => {
        const f = await tx.query<{ f: string }>("SELECT public.freeze_account_day($1) AS f", [id]);
        await tx.query("SELECT public.witness_account_day_fence($1,$2)", [id, f.rows[0]!.f]);
      }),
    ).rejects.toThrow("FENCE_COMMIT_NOT_OBSERVED");
    expect((await authority(id))["fence_id"]).toBeNull();
  });
  it("a freeze committed after midnight cannot acquire a fabricated earlier witness", async () => {
    const id = await seed();
    await clock(FREEZE);
    const tx = await db.client.pool.connect();
    try {
      await tx.query("BEGIN");
      const f = await tx.query<{ f: string }>("SELECT public.freeze_account_day($1) AS f", [id]);
      await clock(AFTER);
      await tx.query("COMMIT");
      const witnessed = await db.client.query(
        "SELECT public.witness_account_day_fence($1,$2) AS ok",
        [id, f.rows[0]!.f],
      );
      expect(witnessed.rows[0]).toEqual({ ok: false });
      await service.recoverAccount(id);
      expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
      expect((await authority(id))["status"]).toBe("BLOCKED");
    } finally {
      await tx.query("ROLLBACK");
      tx.release();
    }
  });
  it("a settlement started before midnight and committed after remains durable but its boundary is unproven", async () => {
    const id = await seed();
    const writer = await db.client.pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SELECT set_config('prop_venturas.balance_mutation_source',$1,true)", [
        JSON.stringify({
          tradingAccountId: id,
          sourceType: "TRADE_SETTLEMENT",
          sourceEventId: randomUUID(),
        }),
      ]);
      await writer.query("UPDATE trading_accounts SET balance=balance+10 WHERE id=$1", [id]);
      await clock(FREEZE);
      const recovery = service.recoverAccount(id);
      await clock(AFTER);
      await writer.query("COMMIT");
      await recovery;
      await service.recoverAccount(id);
      expect(
        (
          await db.client.query(
            "SELECT balance::text,balance_version::text FROM trading_accounts WHERE id=$1",
            [id],
          )
        ).rows[0],
      ).toEqual({ balance: "10010.00000000", balance_version: "1" });
      expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
      expect((await authority(id))["status"]).toBe("BLOCKED");
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });
  it.each([
    "TRADE_SETTLEMENT",
    "ADMIN_BALANCE_ADJUSTMENT",
    "FUNDED_PAYOUT",
    "CHALLENGE_BREACH_FINALIZATION",
    "COMPETITION_BREACH_FINALIZATION",
  ] as const)("%s cannot slip behind a committed boundary fence", async (type) => {
    const id = await seed(type === "FUNDED_PAYOUT" ? "FUNDED" : "CHALLENGE");
    await freeze(id);
    await expect(
      withTransaction(db.client.pool, (tx) => mutate(tx, id, "-1", type)),
    ).rejects.toThrow("ACCOUNT_DAY_FENCED");
    expect(
      (
        await db.client.query(
          "SELECT balance::text,balance_version::text FROM trading_accounts WHERE id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ balance: "10000.00000000", balance_version: "0" });
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await counts(id)).toEqual({
      captures: 1,
      states: type === "FUNDED_PAYOUT" ? 0 : 1,
      outbox: type === "FUNDED_PAYOUT" ? 0 : 1,
    });
  });
  it("settlement queued behind boundary capture rejects instead of changing its execution day", async () => {
    const id = await seed();
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    await expect(
      db.client.query("SELECT public.assert_account_day_write($1,$2)", [
        id,
        new Date("2026-10-09T23:57:00Z"),
      ]),
    ).rejects.toThrow("EXECUTION_DAY_CONFLICT");
    expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
  });
  it.each(["MARKET", "LIMIT"] as const)(
    "actual %s opening/fill crossing midnight rolls back the position and execution",
    async (type) => {
      const id = await seed();
      const oid = randomUUID();
      await db.client.query(
        `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version)
      VALUES($1,$2,$3,$4,'BUY','EURUSD',1,$5,$6,$7,0)`,
        [
          oid,
          id,
          oid,
          type,
          type === "MARKET" ? null : "1.2",
          type === "MARKET" ? "ACCEPTED" : "TRIGGERED",
          now,
        ],
      );
      await freeze(id);
      await clock(AFTER);
      await service.recoverAccount(id);
      const input: PersistOpeningExecutionInput = {
        accountId: id,
        orderId: oid,
        expectedOrderStatus: type === "MARKET" ? "ACCEPTED" : "TRIGGERED",
        executionId: randomUUID(),
        positionId: randomUUID(),
        rawProviderBid: "1.1",
        rawProviderAsk: "1.1001",
        effectiveBid: "1.1",
        effectiveAsk: "1.1001",
        spreadMarkupPoints: "0",
        slippagePoints: "0",
        slippageCategory: "MARKET",
        baseExecutionPrice: "1.1001",
        executionPrice: "1.1001",
        commission: "0",
        swap: "0",
        provider: "test-provider",
        providerTimestamp: INITIAL,
        executedAt: INITIAL,
        requiredMargin: "1000",
        policy: { maxOpenPositions: 10, hedgingRestricted: false },
      };
      await expect(
        new PostgresExecutionPersistence(db.client).persistOpeningExecution(input),
      ).rejects.toThrow();
      expect(
        (
          await db.client.query(
            "SELECT (SELECT count(*)::int FROM positions WHERE trading_account_id=$1) AS positions,(SELECT count(*)::int FROM trade_executions WHERE trading_account_id=$1) AS executions",
            [id],
          )
        ).rows[0],
      ).toEqual({ positions: 0, executions: 0 });
    },
  );
  it.each(["ADMIN_BALANCE_ADJUSTMENT", "FUNDED_PAYOUT"] as const)(
    "%s cannot bypass the controlled capital-movement contract",
    async (type) => {
      const id = await seed(type === "FUNDED_PAYOUT" ? "FUNDED" : "CHALLENGE");
      await freeze(id);
      await clock(AFTER);
      await service.recoverAccount(id);
      const original = await states(id);
      if (type === "FUNDED_PAYOUT") {
        await expect(
          withTransaction(db.client.pool, (tx) => mutate(tx, id, "-500", type)),
        ).rejects.toThrow("FUNDED_CAPITAL_STATIC_FLOOR_OR_FLATNESS_UNPROVEN");
        expect((await authority(id))["status"]).toBe("OPEN");
      } else {
        // Legacy direct non-funded writers stay durably contained; the public
        // command rejects this purpose before making a financial mutation.
        await withTransaction(db.client.pool, (tx) => mutate(tx, id, "-500", type));
        expect((await authority(id))["blocked_reason"]).toBe("CAPITAL_MOVEMENT_POLICY_UNRESOLVED");
        await expect(
          db.client.query("SELECT public.assert_account_day_write($1)", [id]),
        ).rejects.toThrow("ACCOUNT_DAY_FENCED");
      }
      expect(await states(id)).toEqual(original);
    },
  );
  it("multiple balance mutations preserve every version and capture the last committed pre-freeze closed balance", async () => {
    const id = await seed();
    await withTransaction(db.client.pool, async (tx) => {
      await mutate(tx, id, "10");
      await mutate(tx, id, "20");
      await mutate(tx, id, "-15");
    });
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect((await states(id))[1]).toMatchObject({
      balance_version: "3",
      reference_balance: "10015.00000000",
    });
    expect(
      (
        await db.client.query(
          "SELECT count(*)::int AS n FROM balance_mutations WHERE trading_account_id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ n: 4 });
  });
  it("evaluation trailing high water rises atomically and never moves downward", async () => {
    const id = await seed();
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "100"));
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(
      (
        await db.client.query(
          "SELECT highest_balance::text,current_floor::text,version::text FROM drawdown_states WHERE trading_account_id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ highest_balance: "10100.00000000", current_floor: "9696.00000000", version: "1" });
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "-50"));
    await clock(new Date("2026-10-10T23:58:01Z"));
    await service.recoverAccount(id);
    await clock(new Date("2026-10-11T00:00:05Z"));
    await service.recoverAccount(id);
    expect(
      (
        await db.client.query(
          "SELECT highest_balance::text,current_floor::text,version::text FROM drawdown_states WHERE trading_account_id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ highest_balance: "10100.00000000", current_floor: "9696.00000000", version: "1" });
  });
  it("funded rollover keeps original principal and the static maximum floor unchanged", async () => {
    const id = await seed("FUNDED");
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "300"));
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await states(id)).toEqual([]);
    expect(await counts(id)).toEqual({ captures: 1, states: 0, outbox: 0 });
    expect((await authority(id))["status"]).toBe("OPEN");
    expect(
      (
        await db.client.query(
          "SELECT reference_balance::text,current_floor::text,version::text FROM drawdown_states WHERE trading_account_id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({
      reference_balance: "10000.00000000",
      current_floor: "9800.00000000",
      version: "0",
    });
  });
  it("a funded proven flat static breach remains quarantined without creating daily evidence", async () => {
    const id = await seed("FUNDED");
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "-200"));
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await states(id)).toEqual([]);
    expect(await counts(id)).toEqual({ captures: 1, states: 0, outbox: 0 });
    expect((await authority(id))["blocked_reason"]).toBe(
      "FUNDED_STATIC_BREACH_RECONCILIATION_REQUIRED",
    );
    const engine = runtime();
    try {
      expect((await engine.start()).phase).toBe("RECONCILIATION_FAILED");
    } finally {
      await engine.stop();
    }
  });
  it.each([["CHALLENGE", "-401", "9599.00000000"]] as const)(
    "%s verified rollover cannot restore READY after a loss committed without its terminal claim",
    async (purpose, loss, balance) => {
      const id = await seed(purpose);
      await withTransaction(db.client.pool, (tx) => mutate(tx, id, loss));
      await freeze(id);
      await clock(AFTER);
      await service.recoverAccount(id);
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
      expect((await states(id))[1]).toMatchObject({
        reference_balance: balance,
        reference_equity: balance,
        provenance: "UTC_FENCE_VERIFIED",
      });
      expect((await authority(id))["blocked_reason"]).toBe(
        "BOUNDARY_BREACH_RECONCILIATION_REQUIRED",
      );
      const engine = runtime();
      try {
        expect((await engine.start()).phase).toBe("RECONCILIATION_FAILED");
      } finally {
        await engine.stop();
      }
      await service.recoverAccount(id);
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
    },
  );
  it("verified open equity at the new daily floor remains contained for terminal breach reconciliation", async () => {
    const id = await seed();
    await position(id);
    await freeze(id);
    await clock(MIDNIGHT);
    await quote({ bid: "1.098", ask: "1.0981" });
    await clock(AFTER);
    await service.recoverAccount(id);
    expect((await states(id))[1]).toMatchObject({
      reference_equity: "9800.00000000",
      daily_floor: "9800.00000000",
      equity_evidence: "VERIFIED_MARKET",
    });
    expect((await authority(id))["blocked_reason"]).toBe("BOUNDARY_BREACH_RECONCILIATION_REQUIRED");
    const engine = runtime();
    try {
      expect((await engine.start()).ready).toBe(false);
    } finally {
      await engine.stop();
    }
  });

  it("open exposure uses exact midnight executable quotes and persists truthful equity", async () => {
    const id = await seed();
    await position(id);
    await freeze(id);
    await clock(MIDNIGHT);
    await quote();
    await clock(AFTER);
    await service.recoverAccount(id);
    expect((await states(id))[1]).toMatchObject({
      reference_balance: "10000.00000000",
      reference_equity: "11000.00000000",
      equity_evidence: "VERIFIED_MARKET",
    });
    expect((await counts(id))!.states).toBe(1);
  });
  it.each([30_000, 29_999, 1])(
    "accepts an original provider quote %i milliseconds before midnight",
    async (age) => {
      const id = await seed();
      await position(id);
      await freeze(id);
      await clock(AFTER);
      const providerTimestamp = new Date(MIDNIGHT.getTime() - age).toISOString();
      await quote({ providerTimestamp });
      await service.recoverAccount(id);
      expect((await states(id))[1]).toMatchObject({ reference_equity: "11000.00000000" });
      const durable = (
        await db.client.query("SELECT provider_timestamp FROM risk_boundary_quotes", [])
      ).rows[0]!;
      expect(durable["provider_timestamp"]).toEqual(new Date(providerTimestamp));
      expect(
        ((await states(id))[1]!["quote_evidence"] as { provider_timestamp: string }[])[0]!
          .provider_timestamp,
      ).toBe(providerTimestamp);
    },
  );
  it.each([
    { providerTimestamp: "2026-10-09T23:59:29.999Z" },
    { providerTimestamp: "2026-10-10T00:00:00.001Z" },
    {
      providerTimestamp: "2026-10-09T23:59:59.000Z",
      receivedTimestamp: "2026-10-09T23:59:58.999Z",
    },
    { receivedTimestamp: "2026-10-10T00:00:05.001Z" },
  ])("rejects out-of-window or future timestamp evidence %j", async (overrides) => {
    await clock(AFTER);
    expect(await quote(overrides)).toBe(false);
    expect(
      (await db.client.query("SELECT count(*)::int AS n FROM risk_boundary_quotes", [])).rows[0],
    ).toEqual({ n: 0 });
  });
  it.each([
    ["2026-10-09T23:59:29.999Z", "2026-10-10T00:00:00.000Z"],
    ["2026-10-10T00:00:00.001Z", "2026-10-10T00:00:00.001Z"],
    ["2026-10-09T23:59:59.000Z", "2026-10-09T23:59:58.999Z"],
    ["2026-10-10T00:00:00.000Z", "2026-10-10T00:00:05.001Z"],
  ])(
    "database rejects invalid original provider/receipt timestamps %s %s",
    async (provider, received) => {
      await clock(AFTER);
      await expect(
        db.client.query(
          "SELECT public.record_risk_boundary_quote($1,'EURUSD',1.11,1.1101,'test-provider','test-feed',$2,$3)",
          [MIDNIGHT, provider, received],
        ),
      ).rejects.toThrow("BOUNDARY_QUOTE_TIMESTAMP_INVALID");
      expect(
        (await db.client.query("SELECT count(*)::int AS n FROM risk_boundary_quotes", [])).rows[0],
      ).toEqual({ n: 0 });
    },
  );
  it.each(["provider", "provider_timestamp"])(
    "database daily evidence rejects a forged %s",
    async (field) => {
      const id = await seed();
      await position(id);
      await freeze(id);
      await clock(AFTER);
      await quote({ providerTimestamp: "2026-10-09T23:59:50.001Z" });
      const capture = (
        await db.client.query<{ id: string }>(
          "SELECT public.capture_account_day_boundary($1,'2026-10-10') AS id",
          [id],
        )
      ).rows[0]!.id;
      const evidence = (
        await db.client.query(
          "SELECT id,symbol,bid::text,ask::text,provider,provider_timestamp FROM risk_boundary_quotes",
          [],
        )
      ).rows[0]!;
      const forged = {
        ...evidence,
        [field]: field === "provider" ? "forged-provider" : "2026-10-09T23:59:50.002Z",
      };
      await expect(
        db.client.query(
          `INSERT INTO daily_risk_states
      (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,
       captured_at,rule_snapshot_version,provenance,balance_version,boundary_capture_id,equity_evidence,quote_evidence)
      VALUES($1,$2,'2026-10-10',10000,11000,10000,9800,'EOD_MAX',$3,1,'UTC_FENCE_VERIFIED',0,$4,'VERIFIED_MARKET',$5::jsonb)`,
          [randomUUID(), id, now, capture, JSON.stringify([forged])],
        ),
      ).rejects.toThrow("BOUNDARY_QUOTES_UNPROVEN");
      expect(await counts(id)).toEqual({ captures: 1, states: 0, outbox: 0 });
    },
  );
  it("a quote conflict waits for an uncommitted boundary daily insert before quarantining its user", async () => {
    const id = await seed();
    await position(id);
    await freeze(id);
    await clock(AFTER);
    await quote({ providerTimestamp: "2026-10-09T23:59:50.001Z" });
    const boundary = await db.client.pool.connect();
    const conflict = await db.client.pool.connect();
    let conflicting: Promise<unknown> | undefined;
    try {
      await boundary.query("BEGIN");
      await boundary.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [id]);
      const capture = (
        await boundary.query<{ id: string }>(
          "SELECT public.capture_account_day_boundary($1,'2026-10-10') AS id",
          [id],
        )
      ).rows[0]!.id;
      const evidence = (
        await boundary.query(
          "SELECT id,symbol,bid::text,ask::text,provider,provider_timestamp FROM risk_boundary_quotes",
        )
      ).rows;
      await boundary.query(
        `INSERT INTO daily_risk_states
        (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,
         captured_at,rule_snapshot_version,provenance,balance_version,boundary_capture_id,equity_evidence,quote_evidence)
        VALUES($1,$2,'2026-10-10',10000,11000,10000,9800,'EOD_MAX',$3,1,'UTC_FENCE_VERIFIED',0,$4,'VERIFIED_MARKET',$5::jsonb)`,
        [randomUUID(), id, now, capture, JSON.stringify(evidence)],
      );
      const boundaryPid = (await boundary.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]!.pid;
      const conflictPid = (await conflict.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]!.pid;
      conflicting = conflict.query(
        "SELECT public.record_risk_boundary_quote($1,'EURUSD',1.12,1.1201,'test-provider','test-feed',$2,$3) AS result",
        [MIDNIGHT, "2026-10-09T23:59:50.001Z", MIDNIGHT],
      );
      // Observe PostgreSQL's real lock wait; a JavaScript timer proves no ordering.
      const deadline = Date.now() + 3000;
      let waitsForBoundary = false;
      while (Date.now() < deadline) {
        waitsForBoundary = (
          await db.client.query<{ blocked: boolean }>(
            "SELECT $1::int=ANY(pg_blocking_pids($2)) AS blocked",
            [boundaryPid, conflictPid],
          )
        ).rows[0]!.blocked;
        if (waitsForBoundary) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waitsForBoundary).toBe(true);
      expect((await counts(id))!.states).toBe(0);
      await boundary.query("COMMIT");
      await expect(conflicting).resolves.toMatchObject({
        rows: [{ result: { conflicted: true } }],
      });
      expect((await counts(id))!.states).toBe(1);
      expect((await authority(id))["blocked_reason"]).toBe("BOUNDARY_QUOTE_CONFLICT");
      expect((await authority(id))["diagnostic"]).toMatchObject({ permanent: true });
      await service.recoverAccount(id);
      await expect(
        db.client.query("SELECT public.assert_account_day_write($1)", [id]),
      ).rejects.toThrow("ACCOUNT_DAY_FENCED");
    } finally {
      await boundary.query("ROLLBACK");
      if (conflicting !== undefined) await Promise.allSettled([conflicting]);
      boundary.release();
      conflict.release();
    }
  });
  it("an unused conflicted older tick cannot quarantine an account proven with a later tick", async () => {
    const id = await seed();
    await position(id);
    await freeze(id);
    await clock(AFTER);
    await quote({ providerTimestamp: "2026-10-09T23:59:40.000Z", bid: "1.105", ask: "1.1051" });
    await quote({ providerTimestamp: "2026-10-09T23:59:50.000Z" });
    await service.recoverAccount(id);
    const original = await states(id);
    expect(
      await quote({ providerTimestamp: "2026-10-09T23:59:40.000Z", bid: "1.106", ask: "1.1061" }),
    ).toBe(true);
    expect(await states(id)).toEqual(original);
    expect((await authority(id))["status"]).toBe("OPEN");
    expect(
      (
        await db.client.query("SELECT public.account_day_history_issue($1,'2026-10-10') AS issue", [
          id,
        ])
      ).rows[0],
    ).toEqual({ issue: null });
  });
  it("selects the latest genuine tick and retains selected historical evidence when later ticks arrive", async () => {
    const id = await seed();
    await position(id);
    await freeze(id);
    await clock(AFTER);
    await quote({ providerTimestamp: "2026-10-09T23:59:40.000Z", bid: "1.105", ask: "1.1051" });
    await quote({ providerTimestamp: "2026-10-09T23:59:50.001Z" });
    // A crash/failure after daily-state COMMIT but before authority release.
    await db.client.query(
      "CREATE FUNCTION fail_quote_release_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='OPEN' THEN RAISE EXCEPTION 'RELEASE_INTERRUPTED'; END IF; RETURN NEW; END $$",
      [],
    );
    await db.client.query(
      "CREATE TRIGGER fail_quote_release_test BEFORE UPDATE ON account_day_authorities FOR EACH ROW EXECUTE FUNCTION fail_quote_release_test()",
      [],
    );
    try {
      await expect(service.recoverAccount(id)).rejects.toThrow("RELEASE_INTERRUPTED");
    } finally {
      await db.client.query("DROP TRIGGER fail_quote_release_test ON account_day_authorities", []);
      await db.client.query("DROP FUNCTION fail_quote_release_test()", []);
    }
    const original = await states(id);
    expect(original[1]).toMatchObject({ reference_equity: "11000.00000000" });
    await quote({ providerTimestamp: "2026-10-09T23:59:59.999Z", bid: "1.12", ask: "1.1201" });
    await service.recoverAccount(id);
    expect(await states(id)).toEqual(original);
    expect((await authority(id))["status"]).toBe("OPEN");
    expect(
      (
        await db.client.query(
          "SELECT count(*)::int AS n FROM risk_boundary_quotes WHERE conflicted",
          [],
        )
      ).rows[0],
    ).toEqual({ n: 0 });
  });
  it("conflicting ticks isolate only accounts which used that symbol and preserve first diagnostics", async () => {
    const affected = await seed();
    const healthy = await seed();
    await position(affected);
    await clock(FREEZE);
    await service.recover();
    await clock(AFTER);
    await quote();
    await service.recover();
    await quote({ providerId: "conflicting-provider" });
    const originalAuthority = await authority(affected);
    expect(originalAuthority["blocked_reason"]).toBe("BOUNDARY_QUOTE_CONFLICT");
    expect((await authority(healthy))["status"]).toBe("OPEN");
    await service.quarantine([
      {
        code: "DAILY_RISK_HISTORY_UNPROVEN",
        tradingAccountId: affected,
        reason: "SECONDARY_DIAGNOSTIC",
      },
    ]);
    expect(await authority(affected)).toEqual(originalAuthority);
    const engine = runtime();
    try {
      expect((await engine.start()).phase).toBe("READY");
      expect(() => engine.executeAccountCommand(affected, () => Promise.resolve())).toThrow();
      await expect(
        engine.executeAccountCommand(healthy, () => Promise.resolve(true)),
      ).resolves.toBe(true);
    } finally {
      await engine.stop();
    }
  });
  it("a failure to durably isolate an account contains the global recovery batch", async () => {
    const id = await seed();
    await freeze(id);
    await clock(AFTER);
    await db.client.query(
      `CREATE FUNCTION fail_all_account_diagnostics_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SHARED_AUTHORITY_UNAVAILABLE'; END $$`,
      [],
    );
    await db.client.query(
      "CREATE TRIGGER fail_all_account_diagnostics_test BEFORE UPDATE ON account_day_authorities FOR EACH ROW EXECUTE FUNCTION fail_all_account_diagnostics_test()",
      [],
    );
    try {
      await expect(service.recover()).rejects.toThrow("UTC_BOUNDARY_BATCH_INCOMPLETE");
      expect((await authority(id))["status"]).toBe("FROZEN");
    } finally {
      await db.client.query(
        "DROP TRIGGER fail_all_account_diagnostics_test ON account_day_authorities",
        [],
      );
      await db.client.query("DROP FUNCTION fail_all_account_diagnostics_test()", []);
    }
  });
  it("open exposure without trustworthy quotes persists the closed-balance capture but no invented equity or daily state", async () => {
    const id = await seed();
    await position(id);
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await counts(id)).toEqual({ captures: 1, states: 0, outbox: 0 });
    expect((await authority(id))["blocked_reason"]).toBe("BOUNDARY_EQUITY_QUOTES_UNAVAILABLE");
    expect((await authority(id))["diagnostic"]).toMatchObject({ equity: null });
  });
  it("a conflicting accepted midnight quote never overwrites evidence or restores READY", async () => {
    const id = await seed();
    await position(id);
    await freeze(id);
    await clock(MIDNIGHT);
    expect(await quote()).toBe(false);
    await clock(AFTER);
    await service.recoverAccount(id);
    const original = await states(id);
    expect(await quote({ feedInstanceId: "reconnected-feed" })).toBe(false);
    expect(await quote({ bid: "1.12", ask: "1.1201" })).toBe(true);
    expect(
      (await db.client.query("SELECT bid::text,ask::text,conflicted FROM risk_boundary_quotes", []))
        .rows,
    ).toEqual([{ bid: "1.11000000", ask: "1.11010000", conflicted: true }]);
    expect(await states(id)).toEqual(original);
    expect((await authority(id))["blocked_reason"]).toBe("BOUNDARY_QUOTE_CONFLICT");
    const engine = runtime();
    try {
      expect((await engine.start()).ready).toBe(false);
    } finally {
      await engine.stop();
    }
  });
  it("verified flat evidence cannot contain a null equity value", async () => {
    const id = await seed();
    await freeze(id);
    await clock(AFTER);
    const capture = (
      await db.client.query<{ id: string }>(
        "SELECT public.capture_account_day_boundary($1,'2026-10-10') AS id",
        [id],
      )
    ).rows[0]!["id"];
    await expect(
      db.client.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
      daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version,provenance,balance_version,boundary_capture_id,equity_evidence)
      VALUES($1,$2,'2026-10-10',10000,NULL,10000,9800,'EOD_MAX',$3,1,'UTC_FENCE_VERIFIED',0,$4,'VERIFIED_FLAT')`,
        [randomUUID(), id, now, capture],
      ),
    ).rejects.toThrow();
    expect(await counts(id)).toEqual({ captures: 1, states: 0, outbox: 0 });
  });
  it.each(["stale", "missing timestamp", "quality flagged"])(
    "%s quotes cannot fabricate exact-boundary equity",
    async (kind) => {
      const id = await seed();
      await position(id);
      await freeze(id);
      await clock(AFTER);
      await quote(
        kind === "stale"
          ? { providerTimestamp: "2026-10-09T23:59:29.999Z" }
          : kind === "missing timestamp"
            ? { providerTimestamp: null }
            : { qualityFlags: ["ABNORMAL_SPREAD"] },
      );
      await service.recoverAccount(id);
      expect((await counts(id))!.states).toBe(0);
    },
  );
  it("missing opening-execution/margin evidence blocks equity capture", async () => {
    const id = await seed();
    await position(id, false);
    await freeze(id);
    await clock(MIDNIGHT);
    await quote();
    await clock(AFTER);
    await service.recoverAccount(id);
    expect((await authority(id))["blocked_reason"]).toBe("BOUNDARY_POSITION_EVIDENCE_INVALID");
    expect((await counts(id))!.states).toBe(0);
  });
  it("flat today cannot establish a missing historically exposed midnight", async () => {
    const id = await seed();
    const pid = await position(id);
    await db.client.query(
      "UPDATE positions SET status='CLOSED',open_volume=0,closed_at=$2 WHERE id=$1",
      [pid, now],
    );
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
    expect((await authority(id))["status"]).toBe("BLOCKED");
  });
  it("silent accounts are processed by the complete inventory", async () => {
    const id = await seed();
    await clock(FREEZE);
    await service.recover();
    await clock(AFTER);
    await service.recover();
    expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
  });
  it.each([0, 4, 48, 72])(
    "restart after %i hours recovers only continuously frozen flat history, including weekends",
    async (hours) => {
      const id = await seed();
      await freeze(id);
      await clock(new Date(AFTER.getTime() + hours * 3_600_000));
      await new PostgresUtcRiskBoundary(db.client).recover();
      const n = Math.floor(hours / 24) + 1;
      expect(await counts(id)).toEqual({ captures: n, states: n, outbox: n });
      expect((await authority(id))["status"]).toBe("OPEN");
      const engine = runtime();
      try {
        expect((await engine.start()).ready).toBe(true);
      } finally {
        await engine.stop();
      }
    },
  );
  it("same-day Engine restart validates the provisioning exception without inventing prior days", async () => {
    const id = await seed();
    const first = runtime();
    try {
      expect((await first.start()).ready).toBe(true);
    } finally {
      await first.stop();
    }
    const second = runtime();
    try {
      expect((await second.start()).ready).toBe(true);
    } finally {
      await second.stop();
    }
    expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
  });
  it("a valid current-day state cannot hide an unverified intermediate starting day", async () => {
    const id = await seed(); // Inject a legacy historical row via a separately provisioned second account.
    const second = await seed();
    // The DDL-capable fixture owner deliberately simulates corrupted/migrated history.
    await db.client.query(
      "ALTER TABLE daily_risk_states DISABLE TRIGGER daily_risk_evidence_guard",
      [],
    );
    try {
      await db.client.query(
        "UPDATE daily_risk_states SET provenance='LEGACY_UNVERIFIED',balance_version=NULL,equity_evidence='UNAVAILABLE' WHERE trading_account_id=$1",
        [second],
      );
    } finally {
      await db.client.query(
        "ALTER TABLE daily_risk_states ENABLE TRIGGER daily_risk_evidence_guard",
        [],
      );
    }
    await clock(FREEZE);
    await service.recover();
    await clock(AFTER);
    await service.recover();
    expect((await counts(id))!.states).toBe(1);
    expect((await counts(second))!.states).toBe(1);
    expect((await authority(second))["blocked_reason"]).toBe("DAILY_RISK_HISTORY_GAP");
    const engine = runtime();
    try {
      const status = await engine.start();
      expect(status.phase).toBe("READY");
      expect(status.reconciliationIssues.some((i) => i.tradingAccountId === second)).toBe(true);
      expect(() => engine.executeAccountCommand(second, () => Promise.resolve())).toThrow();
      await expect(
        engine.executeAccountCommand(id, () => Promise.resolve("healthy")),
      ).resolves.toBe("healthy");
    } finally {
      await engine.stop();
    }
  });
  it("duplicate concurrent boundary/recovery attempts create exactly one daily state and event", async () => {
    const id = await seed();
    await freeze(id);
    await clock(AFTER);
    await Promise.all([
      new PostgresUtcRiskBoundary(db.client).recoverAccount(id),
      new PostgresUtcRiskBoundary(db.client).recoverAccount(id),
    ]);
    expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
  });
  it("crash before fence commit leaves no reusable witness", async () => {
    const id = await seed();
    await clock(FREEZE);
    await expect(
      withTransaction(db.client.pool, async (tx) => {
        await tx.query<{ f: string }>("SELECT public.freeze_account_day($1)", [id]);
        throw new Error("CRASH");
      }),
    ).rejects.toThrow("CRASH");
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
  });
  it("crash after fence commit but before witness is safely unrecoverable after midnight", async () => {
    const id = await seed();
    await clock(FREEZE);
    await withTransaction(db.client.pool, (tx) =>
      tx.query<{ f: string }>("SELECT public.freeze_account_day($1)", [id]),
    );
    await clock(AFTER);
    await service.recoverAccount(id);
    expect((await counts(id))!.states).toBe(0);
    expect((await authority(id))["status"]).toBe("BLOCKED");
  });
  it("database failure during capture rolls back state, high water and outbox, then exact retry recovers", async () => {
    const id = await seed();
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "100"));
    await freeze(id);
    await clock(AFTER);
    await db.client.query(
      `CREATE FUNCTION fail_boundary_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.provenance='UTC_FENCE_VERIFIED' THEN RAISE EXCEPTION 'INJECTED_DATABASE_FAILURE'; END IF; RETURN NEW; END $$`,
      [],
    );
    await db.client.query(
      "CREATE TRIGGER fail_boundary_test BEFORE INSERT ON daily_risk_states FOR EACH ROW EXECUTE FUNCTION fail_boundary_test()",
      [],
    );
    try {
      await expect(service.recoverAccount(id)).rejects.toThrow("INJECTED_DATABASE_FAILURE");
      expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
      expect(
        (
          await db.client.query(
            "SELECT highest_balance::text FROM drawdown_states WHERE trading_account_id=$1",
            [id],
          )
        ).rows[0],
      ).toEqual({ highest_balance: "10000.00000000" });
    } finally {
      await db.client.query("DROP TRIGGER fail_boundary_test ON daily_risk_states", []);
      await db.client.query("DROP FUNCTION fail_boundary_test()", []);
    }
    await service.recoverAccount(id);
    expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
  });
  it("crash after daily state commit and before outbox consumption replays without a second event", async () => {
    const id = await seed();
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    await new PostgresUtcRiskBoundary(db.client).recoverAccount(id);
    expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
    expect(
      (
        await db.client.query("SELECT published_at FROM outbox_messages WHERE aggregate_id=$1", [
          id,
        ])
      ).rows[0],
    ).toEqual({ published_at: null });
  });
  it("crash between daily-state COMMIT and fence release resumes the committed state exactly once", async () => {
    const id = await seed();
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "100"));
    await freeze(id);
    await clock(AFTER);
    const original = (
      await db.client.query<{ ddl: string }>(
        "SELECT pg_get_functiondef('public.release_account_day(uuid,uuid,date)'::regprocedure) AS ddl",
        [],
      )
    ).rows[0]!.ddl;
    await db.client.query(
      "CREATE OR REPLACE FUNCTION public.release_account_day(account_id uuid,expected_fence uuid,target_day date) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'CRASH_AFTER_DAILY_COMMIT'; END $$",
      [],
    );
    try {
      await expect(service.recoverAccount(id)).rejects.toThrow("CRASH_AFTER_DAILY_COMMIT");
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
      expect((await authority(id))["status"]).toBe("FROZEN");
    } finally {
      await db.client.query(original, []);
    }
    await new PostgresUtcRiskBoundary(db.client).recoverAccount(id);
    expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
    expect((await authority(id))["status"]).toBe("OPEN");
    expect(
      (
        await db.client.query(
          "SELECT highest_balance::text,version::text FROM drawdown_states WHERE trading_account_id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ highest_balance: "10100.00000000", version: "1" });
  });
  describe("BR-D01 max(balance, equity) reference and D-65 half-up 8 dp values", () => {
    // 10000 + 100.12345679 has eight decimals; x * 98 / 100 has ten, so an unrounded recomputation
    // can never equal the numeric(24,8) value the database stored.
    const EIGHT_DP_DELTA = "100.12345679";
    async function crashAfterDailyStateCommit(id: string) {
      const original = (
        await db.client.query<{ ddl: string }>(
          "SELECT pg_get_functiondef('public.release_account_day(uuid,uuid,date)'::regprocedure) AS ddl",
          [],
        )
      ).rows[0]!.ddl;
      await db.client.query(
        "CREATE OR REPLACE FUNCTION public.release_account_day(account_id uuid,expected_fence uuid,target_day date) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'CRASH_AFTER_DAILY_COMMIT'; END $$",
        [],
      );
      try {
        await expect(service.recoverAccount(id)).rejects.toThrow("CRASH_AFTER_DAILY_COMMIT");
      } finally {
        await db.client.query(original, []);
      }
    }
    it("replays a committed daily state for an eight-decimal closed balance without DAILY_STATE_REPLAY_CONFLICT", async () => {
      const id = await seed();
      await withTransaction(db.client.pool, (tx) => mutate(tx, id, EIGHT_DP_DELTA));
      await freeze(id);
      await clock(AFTER);
      await crashAfterDailyStateCommit(id);
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
      await new PostgresUtcRiskBoundary(db.client).recoverAccount(id);
      expect((await authority(id))["blocked_reason"]).toBeNull();
      expect((await authority(id))["status"]).toBe("OPEN");
      expect((await states(id))[1]).toMatchObject({
        reference_balance: "10100.12345679",
        daily_floor: "9898.12098765",
      });
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
    });
    it("validates an eight-decimal trailing high-water floor at the next boundary", async () => {
      const id = await seed();
      await withTransaction(db.client.pool, (tx) => mutate(tx, id, EIGHT_DP_DELTA));
      await freeze(id);
      await clock(AFTER);
      await service.recoverAccount(id);
      expect(
        (
          await db.client.query(
            "SELECT highest_balance::text,current_floor::text FROM drawdown_states WHERE trading_account_id=$1",
            [id],
          )
        ).rows[0],
      ).toEqual({ highest_balance: "10100.12345679", current_floor: "9696.11851852" });
      await clock(new Date("2026-10-10T23:58:01Z"));
      await service.recoverAccount(id);
      await clock(new Date("2026-10-11T00:00:05Z"));
      await service.recoverAccount(id);
      expect((await authority(id))["blocked_reason"]).toBeNull();
      expect((await authority(id))["status"]).toBe("OPEN");
      expect((await states(id)).map((row) => row["broker_trading_day"])).toEqual([
        "2026-10-09",
        "2026-10-10",
        "2026-10-11",
      ]);
    });

    const MAX = "EOD_EQUITY" as const;
    const CLOSED = "EOD_CLOSED_BALANCE" as const;
    async function dailyRow(id: string, day = "2026-10-10") {
      return (
        await db.client.query(
          `SELECT reference_balance::text,reference_equity::text,daily_reference::text,daily_floor::text,
          reference_source,equity_evidence,provenance FROM daily_risk_states
          WHERE trading_account_id=$1 AND broker_trading_day=$2`,
          [id, day],
        )
      ).rows[0];
    }
    async function drawdown(id: string) {
      return (
        await db.client.query(
          "SELECT highest_balance::text,current_floor::text FROM drawdown_states WHERE trading_account_id=$1",
          [id],
        )
      ).rows[0];
    }
    // Full fence cycle for an account with one open EURUSD BUY (1 lot at 1.1) and a midnight quote.
    async function exposedBoundary(id: string, bid: string, ask: string) {
      await position(id);
      await freeze(id);
      await clock(MIDNIGHT);
      await quote({ bid, ask });
      await clock(AFTER);
      await service.recoverAccount(id);
    }

    it("EF-BND-1 flat EQUITY account: the reference is the verified closed equity and the floor is R - 0.02S", async () => {
      const id = await seed("CHALLENGE", MAX);
      await withTransaction(db.client.pool, (tx) => mutate(tx, id, "150"));
      await freeze(id);
      await clock(AFTER);
      await service.recoverAccount(id);
      expect(await dailyRow(id)).toEqual({
        reference_balance: "10150.00000000",
        reference_equity: "10150.00000000",
        daily_reference: "10150.00000000",
        daily_floor: "9950.00000000",
        reference_source: "EOD_MAX",
        equity_evidence: "VERIFIED_FLAT",
        provenance: "UTC_FENCE_VERIFIED",
      });
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
    });
    it("EF-BND-2 open position at midnight with equity above balance: the reference is the market equity, H stays the closed balance", async () => {
      const id = await seed("CHALLENGE", MAX);
      await exposedBoundary(id, "1.11", "1.1101");
      expect(await dailyRow(id)).toEqual({
        reference_balance: "10000.00000000",
        reference_equity: "11000.00000000",
        daily_reference: "11000.00000000",
        daily_floor: "10800.00000000",
        reference_source: "EOD_MAX",
        equity_evidence: "VERIFIED_MARKET",
        provenance: "UTC_FENCE_VERIFIED",
      });
      expect(await drawdown(id)).toEqual({
        highest_balance: "10000.00000000",
        current_floor: "9600.00000000",
      });
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
      expect((await authority(id))["status"]).toBe("OPEN");
    });
    it("EF-BND-3 open position at midnight with equity below balance: the reference is the lower market equity", async () => {
      const id = await seed("CHALLENGE", MAX);
      await exposedBoundary(id, "1.099", "1.0991");
      expect(await dailyRow(id)).toMatchObject({
        reference_balance: "10000.00000000",
        reference_equity: "9900.00000000",
        daily_reference: "9900.00000000",
        daily_floor: "9700.00000000",
      });
      expect((await authority(id))["status"]).toBe("OPEN");
    });
    it("BR-D01 history keeps its basis: an account still on the closed-balance mode ignores a higher equity", async () => {
      const id = await seed("CHALLENGE", CLOSED);
      await exposedBoundary(id, "1.11", "1.1101");
      expect(await dailyRow(id)).toMatchObject({
        reference_equity: "11000.00000000",
        daily_reference: "10000.00000000",
        daily_floor: "9800.00000000",
      });
    });
    it("BR-D01 an account with no recorded mode keeps the closed-balance basis", async () => {
      const id = await seed("CHALLENGE");
      await exposedBoundary(id, "1.11", "1.1101");
      expect(await dailyRow(id)).toMatchObject({
        reference_equity: "11000.00000000",
        daily_reference: "10000.00000000",
      });
    });
    it("EF-BND-8 the boundary ratchet backstop raises H with the principal-based floor under EQUITY", async () => {
      const id = await seed("CHALLENGE", MAX);
      await withTransaction(db.client.pool, (tx) => mutate(tx, id, "150"));
      await freeze(id);
      await clock(AFTER);
      await service.recoverAccount(id);
      expect(await drawdown(id)).toEqual({
        highest_balance: "10150.00000000",
        current_floor: "9750.00000000",
      });
    });
    it("EF-BND-8 a stored trailing floor that is not H - 0.04S blocks the boundary under EQUITY", async () => {
      const id = await seed("CHALLENGE", CLOSED);
      // The closed-balance formula for H 11000 stores 10560; EQUITY requires 11000 - 400 = 10600.
      await db.client.query(
        "UPDATE drawdown_states SET highest_balance=11000,current_floor=10560 WHERE trading_account_id=$1",
        [id],
      );
      await db.client.query(
        `UPDATE trading_accounts SET rule_snapshot=rule_snapshot || '{"dailyReferenceMode":"EOD_EQUITY"}'::jsonb WHERE id=$1`,
        [id],
      );
      await freeze(id);
      await clock(AFTER);
      await service.recoverAccount(id);
      expect((await authority(id))["blocked_reason"]).toBe("BOUNDARY_DRAWDOWN_EVIDENCE_INVALID");
      expect(await dailyRow(id)).toBeUndefined();
    });
    it("EF-BND-4 equity exactly at the maximum floor H - 0.04S stays contained (inclusive); the daily floor sits below R", async () => {
      const id = await seed("CHALLENGE", MAX);
      await exposedBoundary(id, "1.096", "1.0961");
      expect(await dailyRow(id)).toMatchObject({
        reference_equity: "9600.00000000",
        daily_reference: "9600.00000000",
        daily_floor: "9400.00000000",
      });
      expect((await authority(id))["blocked_reason"]).toBe(
        "BOUNDARY_BREACH_RECONCILIATION_REQUIRED",
      );
    });
    it("EF-BND-5 eight-decimal balance and equity are rounded half-up to 8 dp and replay without conflict", async () => {
      const id = await seed("CHALLENGE", MAX);
      await withTransaction(db.client.pool, (tx) => mutate(tx, id, "0.12345679"));
      await position(id);
      await freeze(id);
      await clock(MIDNIGHT);
      await quote();
      await clock(AFTER);
      await crashAfterDailyStateCommit(id);
      const committed = {
        reference_balance: "10000.12345679",
        reference_equity: "11000.12345679",
        daily_reference: "11000.12345679",
        // 11000.12345679 - 10000 * 2 / 100
        daily_floor: "10800.12345679",
      };
      expect(await dailyRow(id)).toMatchObject(committed);
      await new PostgresUtcRiskBoundary(db.client).recoverAccount(id);
      expect((await authority(id))["blocked_reason"]).toBeNull();
      expect((await authority(id))["status"]).toBe("OPEN");
      expect(await dailyRow(id)).toMatchObject(committed);
      expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
    });
    it("EF-BND-6 a day committed under the closed-balance basis is a permanent replay conflict if the snapshot switches to EQUITY mid-replay (adoption is between days, D16)", async () => {
      const id = await seed("CHALLENGE", CLOSED);
      await position(id);
      await freeze(id);
      await clock(MIDNIGHT);
      await quote();
      await clock(AFTER);
      await crashAfterDailyStateCommit(id);
      expect(await dailyRow(id)).toMatchObject({ daily_reference: "10000.00000000" });
      await db.client.query(
        `UPDATE trading_accounts SET rule_snapshot=rule_snapshot || '{"dailyReferenceMode":"EOD_EQUITY"}'::jsonb WHERE id=$1`,
        [id],
      );
      await new PostgresUtcRiskBoundary(db.client).recoverAccount(id);
      expect((await authority(id))["blocked_reason"]).toBe("DAILY_STATE_REPLAY_CONFLICT");
      expect(await dailyRow(id)).toMatchObject({ daily_reference: "10000.00000000" });
    });
    it("BR-D01 the next boundary after the switch uses the new basis and never rewrote earlier days", async () => {
      const id = await seed("CHALLENGE", CLOSED);
      await position(id);
      await freeze(id);
      await clock(MIDNIGHT);
      await quote();
      await clock(AFTER);
      await service.recoverAccount(id);
      const before = await dailyRow(id);
      expect(before).toMatchObject({ daily_reference: "10000.00000000" });
      await db.client.query(
        `UPDATE trading_accounts SET rule_snapshot=rule_snapshot || '{"dailyReferenceMode":"EOD_EQUITY"}'::jsonb WHERE id=$1`,
        [id],
      );
      const nextMidnight = new Date("2026-10-11T00:00:00Z");
      await clock(new Date("2026-10-10T23:58:01Z"));
      await service.recoverAccount(id);
      await clock(nextMidnight);
      await quote({
        providerTimestamp: nextMidnight.toISOString(),
        receivedTimestamp: nextMidnight.toISOString(),
        bid: "1.12",
        ask: "1.1201",
      });
      await clock(new Date("2026-10-11T00:00:05Z"));
      await service.recoverAccount(id);
      expect(await dailyRow(id)).toEqual(before);
      expect(await dailyRow(id, "2026-10-11")).toMatchObject({
        reference_balance: "10000.00000000",
        reference_equity: "12000.00000000",
        daily_reference: "12000.00000000",
        daily_floor: "11800.00000000",
      });
    });

    async function forgedDay(
      id: string,
      overrides: { reference: string; floor: string; equity?: string },
    ) {
      await position(id);
      await freeze(id);
      await clock(AFTER);
      await quote({ providerTimestamp: "2026-10-09T23:59:50.001Z" });
      const capture = (
        await db.client.query<{ id: string }>(
          "SELECT public.capture_account_day_boundary($1,'2026-10-10') AS id",
          [id],
        )
      ).rows[0]!.id;
      const evidence = (
        await db.client.query(
          "SELECT id,symbol,bid::text,ask::text,provider,provider_timestamp FROM risk_boundary_quotes",
          [],
        )
      ).rows[0]!;
      return db.client.query(
        `INSERT INTO daily_risk_states
      (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,
       captured_at,rule_snapshot_version,provenance,balance_version,boundary_capture_id,equity_evidence,quote_evidence)
      VALUES($1,$2,'2026-10-10',10000,$3,$4,$5,'EOD_MAX',$6,1,'UTC_FENCE_VERIFIED',0,$7,'VERIFIED_MARKET',$8::jsonb)`,
        [
          randomUUID(),
          id,
          overrides.equity ?? "11000",
          overrides.reference,
          overrides.floor,
          now,
          capture,
          JSON.stringify([evidence]),
        ],
      );
    }
    it.each([
      // reference, floor, expected database error
      ["10000", "9800", "BOUNDARY_DAILY_EVIDENCE_CONFLICT"], // closed balance while equity is higher
      ["11000.00000001", "10800.00000001", "BOUNDARY_DAILY_EVIDENCE_CONFLICT"], // above the equity
      ["10999.99999999", "10799.99999999", "BOUNDARY_DAILY_EVIDENCE_CONFLICT"], // below the equity
      ["11000", "9800", "BOUNDARY_RULE_PERCENT_INVALID"], // floor of the wrong reference
      ["11000", "10800.00000001", "BOUNDARY_RULE_PERCENT_INVALID"], // floor off by one minor unit
      ["11000", "10780", "BOUNDARY_RULE_PERCENT_INVALID"], // the superseded percent-of-reference floor
    ] as const)(
      "EF-BND-7 trigger under EQUITY rejects reference %s with floor %s (%s)",
      async (reference, floor, error) => {
        const id = await seed("CHALLENGE", MAX);
        await expect(forgedDay(id, { reference, floor })).rejects.toThrow(error);
        expect(await dailyRow(id)).toBeUndefined();
      },
    );
    it("EF-BND-7 trigger under EQUITY accepts exactly round(equity, 8) and its half-up 8 dp floor R - 0.02S", async () => {
      const id = await seed("CHALLENGE", MAX);
      await forgedDay(id, { reference: "11000", floor: "10800" });
      expect(await dailyRow(id)).toMatchObject({
        daily_reference: "11000.00000000",
        daily_floor: "10800.00000000",
      });
    });
    it("EF-BND-7 trigger under EQUITY accepts a reference below the closed balance when equity is lower", async () => {
      const id = await seed("CHALLENGE", MAX);
      await forgedDay(id, { reference: "9900", floor: "9700", equity: "9900" });
      expect(await dailyRow(id)).toMatchObject({ daily_reference: "9900.00000000" });
    });
    it("EF-BND-7 trigger under EQUITY rejects the closed balance as the reference when equity is lower", async () => {
      const id = await seed("CHALLENGE", MAX);
      await expect(
        forgedDay(id, { reference: "10000", floor: "9800", equity: "9900" }),
      ).rejects.toThrow("BOUNDARY_DAILY_EVIDENCE_CONFLICT");
    });
    it.each([[undefined], [CLOSED]] as const)(
      "BR-D01 trigger keeps the closed-balance contract for mode %s: an equity-based reference is rejected",
      async (mode) => {
        const id = await seed("CHALLENGE", mode);
        await expect(forgedDay(id, { reference: "11000", floor: "10780" })).rejects.toThrow(
          "BOUNDARY_DAILY_EVIDENCE_CONFLICT",
        );
      },
    );
    it("BR-D01 trigger keeps the closed-balance contract for legacy accounts: the balance reference is accepted", async () => {
      const id = await seed("CHALLENGE", CLOSED);
      await forgedDay(id, { reference: "10000", floor: "9800" });
      expect(await dailyRow(id)).toMatchObject({ daily_reference: "10000.00000000" });
    });

    describe("FI-01 scheduled capture at 00:00 UTC (EQUITY mode)", () => {
      it("normal boundary: a freeze committed before midnight is captured exactly once at the new day", async () => {
        const id = await seed("CHALLENGE", MAX);
        await withTransaction(db.client.pool, (tx) => mutate(tx, id, "75.5"));
        await freeze(id);
        await clock(AFTER);
        await service.recoverAccount(id);
        expect(await dailyRow(id)).toMatchObject({
          daily_reference: "10075.50000000",
          daily_floor: "9875.50000000",
        });
        expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        expect((await authority(id))["status"]).toBe("OPEN");
      });
      it("Engine outage across the whole fence window fails closed: no capture, no daily state, support state set", async () => {
        const id = await seed("CHALLENGE", MAX);
        // No Engine (and no other fencer) ran between 23:58:00 and 00:00:00.
        await clock(AFTER);
        await service.recoverAccount(id);
        expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
        const blocked = await authority(id);
        expect(blocked["status"]).toBe("BLOCKED");
        expect(blocked["blocked_reason"]).toBe("BOUNDARY_EVIDENCE_UNPROVEN");
        expect(await dailyRow(id)).toBeUndefined();
        // Restarting later cannot invent the reference either.
        await clock(new Date("2026-10-10T02:00:00Z"));
        await new PostgresUtcRiskBoundary(db.client).recoverAccount(id);
        expect(await counts(id)).toEqual({ captures: 0, states: 0, outbox: 0 });
        expect((await authority(id))["status"]).toBe("BLOCKED");
      });
      it("catch-up after a two hour Engine outage captures the fenced account's exact midnight balance", async () => {
        const id = await seed("CHALLENGE", MAX);
        await withTransaction(db.client.pool, (tx) => mutate(tx, id, "42"));
        await freeze(id);
        await clock(new Date("2026-10-10T02:00:00Z"));
        await new PostgresUtcRiskBoundary(db.client).recover();
        expect(await dailyRow(id)).toMatchObject({
          reference_balance: "10042.00000000",
          daily_reference: "10042.00000000",
          daily_floor: "9842.00000000",
        });
        expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        const b = (
          await db.client.query(
            "SELECT boundary_at,witnessed_at FROM risk_boundary_captures WHERE trading_account_id=$1",
            [id],
          )
        ).rows[0]!;
        expect(b["boundary_at"]).toEqual(MIDNIGHT);
        expect(b["witnessed_at"]).toEqual(FREEZE);
        expect((await authority(id))["status"]).toBe("OPEN");
      });
      it("a second instance recovering concurrently creates exactly one capture, state and event", async () => {
        const id = await seed("CHALLENGE", MAX);
        await position(id);
        await freeze(id);
        await clock(MIDNIGHT);
        await quote();
        await clock(AFTER);
        await Promise.all([
          new PostgresUtcRiskBoundary(db.client).recoverAccount(id),
          new PostgresUtcRiskBoundary(db.client).recoverAccount(id),
          new PostgresUtcRiskBoundary(db.client).recoverAccount(id),
        ]);
        expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        expect(await dailyRow(id)).toMatchObject({ daily_reference: "11000.00000000" });
        expect((await authority(id))["blocked_reason"]).toBeNull();
        expect((await authority(id))["status"]).toBe("OPEN");
      });
      it("a silent account (no ticks, no commands) is fenced and captured by the full inventory", async () => {
        const id = await seed("CHALLENGE", MAX);
        await clock(FREEZE);
        await service.recover();
        await clock(AFTER);
        await service.recover();
        await service.recover();
        expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        expect(await dailyRow(id)).toMatchObject({ daily_reference: "10000.00000000" });
      });
      it("open position at midnight with no boundary quotes recorded stays fail-closed: no invented reference", async () => {
        const id = await seed("CHALLENGE", MAX);
        await position(id);
        await freeze(id);
        await clock(AFTER);
        await service.recoverAccount(id);
        expect(await counts(id)).toEqual({ captures: 1, states: 0, outbox: 0 });
        expect(await dailyRow(id)).toBeUndefined();
        expect((await authority(id))["blocked_reason"]).toBe("BOUNDARY_EQUITY_QUOTES_UNAVAILABLE");
      });
    });

    describe("FI-01 once per account and day under D1 and D2 (EQUITY mode)", () => {
      async function boundaryQuoteIds() {
        return (
          await db.client.query<{ id: string }>(
            "SELECT id::text FROM risk_boundary_quotes ORDER BY symbol,provider_timestamp",
            [],
          )
        ).rows.map((row) => row.id);
      }
      function evidenceIds(row: { quote_evidence: unknown } | undefined) {
        return ((row?.quote_evidence ?? []) as { id: string }[]).map((q) => q.id);
      }

      // Polls until `expected` sessions wait on a lock, well inside the 1 s boundary lock timeout.
      async function waitForLockWaiters(expected: number) {
        const deadline = Date.now() + 800;
        for (;;) {
          const waiting = (
            await db.client.query<{ waiting: number }>(
              `SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE datname=current_database() AND wait_event_type='Lock'`,
              [],
            )
          ).rows[0]!.waiting;
          if (waiting >= expected) return;
          if (Date.now() >= deadline)
            throw new Error(
              `FI-01-1 fixture: only ${waiting} of ${expected} sessions waited on the account lock within 800 ms`,
            );
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }

      it("FI-01-1 a full pass and a per-account recovery on another instance, released together, capture once through the replay path with the original quotes", async () => {
        const id = await seed("CHALLENGE", MAX);
        await position(id);
        await freeze(id);
        await clock(MIDNIGHT);
        await quote();
        await clock(AFTER);
        // Deterministic interleaving: both callers read the previous effective day and then wait
        // on the account row lock, so the second capture transaction must take the replay path.
        const holder = await db.client.pool.connect();
        let race: Promise<PromiseSettledResult<void>[]> | undefined;
        try {
          await holder.query("BEGIN");
          await holder.query("SELECT 1 FROM trading_accounts WHERE id=$1 FOR UPDATE", [id]);
          race = Promise.allSettled([
            new PostgresUtcRiskBoundary(db.client).recover(),
            new PostgresUtcRiskBoundary(db.client).recoverAccount(id),
          ]);
          await waitForLockWaiters(2);
          await holder.query("COMMIT");
        } catch (error: unknown) {
          await holder.query("ROLLBACK").catch(() => undefined);
          await race;
          throw error;
        } finally {
          holder.release();
        }
        expect((await race).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
        const quoteIds = await boundaryQuoteIds();
        expect(quoteIds).toHaveLength(1);
        const first = (await states(id)).find((row) => row.broker_trading_day === "2026-10-10");
        expect(evidenceIds(first)).toEqual(quoteIds);
        expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        // A later call on the same day takes the freeze branch (outside the window) and is a no-op.
        await new PostgresUtcRiskBoundary(db.client).recoverAccount(id);
        expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        const replayed = (await states(id)).find((row) => row.broker_trading_day === "2026-10-10");
        expect(replayed).toEqual(first);
        expect(evidenceIds(replayed)).toEqual(quoteIds);
        expect(await dailyRow(id)).toMatchObject({
          reference_equity: "11000.00000000",
          daily_reference: "11000.00000000",
          daily_floor: "10800.00000000",
          equity_evidence: "VERIFIED_MARKET",
        });
        const after = await authority(id);
        expect(after["status"]).toBe("OPEN");
        expect(after["blocked_reason"]).toBeNull();
        expect(after["effective_day"]).toBe("2026-10-10");
      });

      it("FI-01-2 a full night through EngineRuntime ends READY with one capture, state and event and a non-permanent OPEN day", async () => {
        const id = await seed("CHALLENGE", MAX);
        await withTransaction(db.client.pool, (tx) => mutate(tx, id, "150"));
        const engine = runtime();
        try {
          expect((await engine.start()).phase).toBe("READY");
          await clock(FREEZE);
          expect(engine.status().phase).toBe("READY");
          // The pre-midnight pass fences the account; a FROZEN day is not an OPEN day, so the
          // account is quarantined (non-permanently) until the boundary is captured.
          const firstPass = await engine.reconcileDailyBoundary();
          expect(firstPass.phase).toBe("RECONCILIATION_FAILED");
          const fenced = await authority(id);
          expect(fenced["status"]).toBe("BLOCKED");
          expect(fenced["witnessed_at"]).toEqual(FREEZE);
          expect(fenced["fence_id"]).not.toBeNull();
          expect(fenced["diagnostic"]).not.toHaveProperty("permanent", true);
          await clock(AFTER);
          expect(engine.status()).toMatchObject({ phase: "RECONCILIATION_FAILED", ready: false });
          const status = await engine.reconcileDailyBoundary();
          expect(status.phase).toBe("READY");
          expect(status.ready).toBe(true);
          expect(status.reconciliationIssues).toEqual([]);
          expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
          expect(await dailyRow(id)).toMatchObject({
            daily_reference: "10150.00000000",
            daily_floor: "9950.00000000",
          });
          const open = await authority(id);
          expect(open["status"]).toBe("OPEN");
          expect(open["effective_day"]).toBe("2026-10-10");
          expect(open["blocked_reason"]).toBeNull();
          expect(open["diagnostic"]).not.toHaveProperty("permanent", true);
          // A further pass on the same day adds nothing.
          expect((await engine.reconcileDailyBoundary()).phase).toBe("READY");
          expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        } finally {
          await engine.stop();
        }
      });

      it("FI-01-3 a mid-day quarantine reopens inside the window and after midnight; a permanent quarantine never freezes", async () => {
        const id = await seed("CHALLENGE", MAX);
        const permanent = await seed("CHALLENGE", MAX);
        await clock(new Date("2026-10-09T12:05:00.000Z"));
        await service.quarantine([
          { code: "DAILY_RISK_HISTORY_UNPROVEN", tradingAccountId: id, reason: "MIDDAY_FIRST" },
        ]);
        await service.quarantine([
          { code: "DAILY_RISK_HISTORY_UNPROVEN", tradingAccountId: id, reason: "MIDDAY_SECOND" },
        ]);
        await db.client.query(
          "SELECT public.block_account_day($1,'DAILY_STATE_REPLAY_CONFLICT','2026-10-09',$2::jsonb)",
          [permanent, JSON.stringify({ permanent: true })],
        );
        const blocked = await authority(id);
        expect(blocked["status"]).toBe("BLOCKED");
        expect(blocked["blocked_reason"]).toBe("MIDDAY_FIRST");
        expect(blocked["fence_id"]).toBeNull();
        expect(blocked["diagnostic"]).toMatchObject({
          reconciliationIssue: { reason: "MIDDAY_FIRST" },
        });
        // Outside the window a blocked day stays blocked.
        await service.recoverAccount(id);
        expect((await authority(id))["status"]).toBe("BLOCKED");

        await clock(FREEZE);
        await service.recoverAccount(id);
        await service.recoverAccount(permanent);
        const frozen = await authority(id);
        expect(frozen["status"]).toBe("FROZEN");
        expect(frozen["witnessed_at"]).toEqual(FREEZE);
        expect(frozen["diagnostic"]).toMatchObject({
          reconciliationIssue: { reason: "MIDDAY_FIRST" },
        });
        const stillBlocked = await authority(permanent);
        expect(stillBlocked["status"]).toBe("BLOCKED");
        expect(stillBlocked["blocked_reason"]).toBe("DAILY_STATE_REPLAY_CONFLICT");
        expect(stillBlocked["fence_id"]).toBeNull();
        expect(stillBlocked["diagnostic"]).toMatchObject({ permanent: true });

        await clock(AFTER);
        await service.recover();
        const open = await authority(id);
        expect(open["status"]).toBe("OPEN");
        expect(open["effective_day"]).toBe("2026-10-10");
        expect(await counts(id)).toEqual({ captures: 1, states: 1, outbox: 1 });
        expect((await authority(permanent))["status"]).toBe("BLOCKED");
        expect(await counts(permanent)).toEqual({ captures: 0, states: 0, outbox: 0 });
      });

      it("FI-01-4 quotes for the first midnight only: day one at market equity, day two blocked with one state; a flat account gets both days", async () => {
        const exposed = await seed("CHALLENGE", MAX);
        const flat = await seed("CHALLENGE", MAX);
        await position(exposed);
        await clock(FREEZE);
        await service.recoverAccount(exposed);
        await service.recoverAccount(flat);
        await clock(MIDNIGHT);
        await quote();
        // No Engine runs again until five seconds after the second midnight; no quote exists for it.
        await clock(new Date("2026-10-11T00:00:05.000Z"));
        await new PostgresUtcRiskBoundary(db.client).recover();

        expect(await counts(exposed)).toEqual({ captures: 2, states: 1, outbox: 1 });
        expect(await dailyRow(exposed)).toMatchObject({
          reference_balance: "10000.00000000",
          reference_equity: "11000.00000000",
          daily_reference: "11000.00000000",
          daily_floor: "10800.00000000",
          equity_evidence: "VERIFIED_MARKET",
        });
        expect(await dailyRow(exposed, "2026-10-11")).toBeUndefined();
        const blocked = await authority(exposed);
        expect(blocked["status"]).toBe("BLOCKED");
        expect(blocked["blocked_reason"]).toBe("BOUNDARY_EQUITY_QUOTES_UNAVAILABLE");
        expect(blocked["diagnostic"]).toMatchObject({ day: "2026-10-11", equity: null });

        expect(await counts(flat)).toEqual({ captures: 2, states: 2, outbox: 2 });
        for (const day of ["2026-10-10", "2026-10-11"])
          expect(await dailyRow(flat, day)).toMatchObject({
            daily_reference: "10000.00000000",
            daily_floor: "9800.00000000",
            equity_evidence: "VERIFIED_FLAT",
          });
        expect((await authority(flat))["status"]).toBe("OPEN");
      });

      it.each([0, 4, 48, 72])(
        "FI-01-5 restart after %i hours in EQUITY mode floors every day at R - 0.02 S, not R x 0.98",
        async (hours) => {
          const id = await seed("CHALLENGE", MAX);
          // R = 10150, S = 10000: R - 0.02S = 9950, whereas R x 0.98 = 9947.
          await withTransaction(db.client.pool, (tx) => mutate(tx, id, "150"));
          await freeze(id);
          await clock(new Date(AFTER.getTime() + hours * 3_600_000));
          await new PostgresUtcRiskBoundary(db.client).recover();
          const n = Math.floor(hours / 24) + 1;
          expect(await counts(id)).toEqual({ captures: n, states: n, outbox: n });
          const verified = (await states(id)).filter(
            (row) => row.provenance === "UTC_FENCE_VERIFIED",
          );
          expect(verified).toHaveLength(n);
          for (const row of verified)
            expect(row).toMatchObject({
              reference_balance: "10150.00000000",
              reference_equity: "10150.00000000",
              daily_floor: "9950.00000000",
            });
          expect(await drawdown(id)).toEqual({
            highest_balance: "10150.00000000",
            current_floor: "9750.00000000",
          });
          expect((await authority(id))["status"]).toBe("OPEN");
          const engine = runtime();
          try {
            expect((await engine.start()).ready).toBe(true);
          } finally {
            await engine.stop();
          }
        },
      );
    });
  });
  it("a failed account transaction does not hide partial batch completion, and retry creates no duplicates", async () => {
    const ids = [await seed(), await seed()].sort();
    const broken = ids[0]!,
      healthy = ids[1]!;
    await clock(FREEZE);
    await service.recover();
    await clock(AFTER);
    await db.client.query(
      `CREATE FUNCTION fail_batch_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.trading_account_id='${broken}'::uuid AND NEW.provenance='UTC_FENCE_VERIFIED' THEN RAISE EXCEPTION 'INJECTED_BATCH_FAILURE'; END IF; RETURN NEW; END $$`,
      [],
    );
    await db.client.query(
      "CREATE TRIGGER fail_batch_test BEFORE INSERT ON daily_risk_states FOR EACH ROW EXECUTE FUNCTION fail_batch_test()",
      [],
    );
    try {
      await expect(service.recover()).resolves.toBeUndefined();
      expect(await counts(broken)).toEqual({ captures: 0, states: 0, outbox: 0 });
      expect((await authority(broken))["blocked_reason"]).toBe("BOUNDARY_TRANSACTION_FAILED");
      expect(await counts(healthy)).toEqual({ captures: 1, states: 1, outbox: 1 });
      expect((await authority(healthy))["status"]).toBe("OPEN");
    } finally {
      await db.client.query("DROP TRIGGER fail_batch_test ON daily_risk_states", []);
      await db.client.query("DROP FUNCTION fail_batch_test()", []);
    }
    await service.recover();
    expect(await counts(broken)).toEqual({ captures: 1, states: 1, outbox: 1 });
    expect(await counts(healthy)).toEqual({ captures: 1, states: 1, outbox: 1 });
  });
  it("an isolated account transaction failure permits healthy startup and a safe full-batch retry", async () => {
    const ids = [await seed(), await seed()].sort(),
      broken = ids[0]!,
      healthy = ids[1]!;
    await clock(FREEZE);
    await service.recover();
    await clock(AFTER);
    const engine = runtime();
    await db.client.query(
      `CREATE FUNCTION fail_startup_boundary_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.trading_account_id='${broken}'::uuid AND NEW.provenance='UTC_FENCE_VERIFIED' THEN RAISE EXCEPTION 'STARTUP_DATABASE_FAILURE'; END IF; RETURN NEW; END $$`,
      [],
    );
    await db.client.query(
      "CREATE TRIGGER fail_startup_boundary_test BEFORE INSERT ON daily_risk_states FOR EACH ROW EXECUTE FUNCTION fail_startup_boundary_test()",
      [],
    );
    try {
      try {
        expect((await engine.start()).phase).toBe("READY");
        expect(() => engine.executeAccountCommand(broken, () => Promise.resolve())).toThrow();
        await expect(
          engine.executeAccountCommand(healthy, () => Promise.resolve("healthy")),
        ).resolves.toBe("healthy");
        expect(engine.ownsRecoveryAuthority).toBe(true);
        expect(await counts(broken)).toEqual({ captures: 0, states: 0, outbox: 0 });
        expect(await counts(healthy)).toEqual({ captures: 1, states: 1, outbox: 1 });
      } finally {
        await db.client.query("DROP TRIGGER fail_startup_boundary_test ON daily_risk_states", []);
        await db.client.query("DROP FUNCTION fail_startup_boundary_test()", []);
      }
      expect((await engine.reconcileDailyBoundary()).ready).toBe(true);
      expect(await counts(broken)).toEqual({ captures: 1, states: 1, outbox: 1 });
      expect(await counts(healthy)).toEqual({ captures: 1, states: 1, outbox: 1 });
    } finally {
      await engine.stop();
    }
  });

  it("unproven day authority permits only terminal liquidation, with durable permanent containment and replay", async () => {
    const id = await seed();
    const pid = await position(id);
    await db.client.query("UPDATE trading_accounts SET status='BREACH_PROCESSING' WHERE id=$1", [
      id,
    ]);
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    const input: PositionCloseInput = {
      accountId: id,
      positionId: pid,
      clientCommandId: `terminal:${pid}`,
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: "-10",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.0999",
      rawProviderAsk: "1.1",
      effectiveBid: "1.0999",
      effectiveAsk: "1.1",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.0999",
      executionPrice: "1.0999",
      closingCommission: "0",
      provider: "test-provider",
      providerTimestamp: now,
      executedAt: now,
      reason: "BREACH_LIQUIDATION",
    };
    const engine = runtime(),
      persistence = new PostgresPositionClosePersistence(
        db.client,
        new DrizzleChallengeSettledExecutionMetrics(db.client, {
          brokerTradingDay: (at) => at.toISOString().slice(0, 10),
        }),
      );
    try {
      expect((await engine.start()).phase).toBe("RECONCILIATION_FAILED");
      const settled = await engine.executeTerminalRecoveryAccountCommand(id, () =>
        persistence.close(input),
      );
      expect(settled).toMatchObject({
        balance: "9990.00000000",
        remainingVolume: "0.00000000",
        replayed: false,
      });
      expect(
        await engine.executeTerminalRecoveryAccountCommand(id, () => persistence.close(input)),
      ).toMatchObject({ replayed: true });
      expect(() => engine.executeAccountCommand(id, () => Promise.resolve())).toThrow();
    } finally {
      await engine.stop();
    }
    expect((await authority(id))["blocked_reason"]).toBe("HISTORY_UNPROVEN_TERMINAL_REDUCTION");
    expect(
      (
        await db.client.query(
          `SELECT (SELECT count(*)::int FROM balance_mutations WHERE trading_account_id=$1 AND source_type='TRADE_SETTLEMENT') AS mutations,
      (SELECT count(*)::int FROM trade_executions WHERE trading_account_id=$1 AND execution_type='LIQUIDATION') AS executions,
      (SELECT count(*)::int FROM positions WHERE trading_account_id=$1 AND status='OPEN') AS open`,
          [id],
        )
      ).rows[0],
    ).toEqual({ mutations: 1, executions: 1, open: 0 });
    await service.recoverAccount(id);
    expect((await counts(id))!.states).toBe(0);
    await expect(
      withTransaction(db.client.pool, async (tx) => {
        await tx.query("SELECT public.begin_account_terminal_reduction($1)", [id]);
        await tx.query(
          `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
          [randomUUID(), id, now],
        );
      }),
    ).rejects.toThrow("TERMINAL_REDUCTION_ONLY");
  });
  it("a previous-day close replay returns its immutable response while hot state retains current balance and verified risk", async () => {
    const id = await seed("FUNDED"),
      pid = await position(id);
    const persistence = new PostgresPositionClosePersistence(
      db.client,
      new DrizzleChallengeSettledExecutionMetrics(db.client, {
        brokerTradingDay: (at) => at.toISOString().slice(0, 10),
      }),
    );
    const input: PositionCloseInput = {
      accountId: id,
      positionId: pid,
      clientCommandId: `old-close:${pid}`,
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: "10",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.1001",
      rawProviderAsk: "1.1002",
      effectiveBid: "1.1001",
      effectiveAsk: "1.1002",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.1001",
      executionPrice: "1.1001",
      closingCommission: "0",
      provider: "test-provider",
      providerTimestamp: now,
      executedAt: now,
      reason: "MANUAL",
    };
    const settled = await persistence.close(input);
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    await withTransaction(db.client.pool, (tx) => mutate(tx, id, "90"));
    const engine = runtime();
    const close = new PositionCloseService(
      engine,
      {} as ConstructorParameters<typeof PositionCloseService>[1],
      {} as ConstructorParameters<typeof PositionCloseService>[2],
      persistence,
      { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
    );
    try {
      expect((await engine.start()).ready).toBe(true);
      const response = await close.close({
        accountId: id,
        positionId: pid,
        clientCommandId: input.clientCommandId,
        volume: "1",
        reason: "MANUAL",
        occurredAt: INITIAL,
      });
      expect(response).toEqual({ ...settled, replayed: true });
      expect(engine.hotState!.requireAccount(id)).toMatchObject({
        balance: "10100.00000000",
        positions: [],
        dailyRiskState: null,
        drawdownState: { currentFloor: "9800.00000000", referenceBalance: "10000.00000000" },
      });
      expect(
        (
          await db.client.query(
            "SELECT balance::text,balance_version::text FROM trading_accounts WHERE id=$1",
            [id],
          )
        ).rows[0],
      ).toEqual({ balance: "10100.00000000", balance_version: "2" });
      expect(
        (
          await db.client.query(
            "SELECT count(*)::int AS n FROM trade_executions WHERE trading_account_id=$1 AND execution_type='CLOSE'",
            [id],
          )
        ).rows[0],
      ).toEqual({ n: 1 });
    } finally {
      await engine.stop();
    }
  });
  it("two Engine owners racing cannot both acquire temporal recovery authority", async () => {
    await seed();
    const a = runtime(),
      b = runtime();
    try {
      const result = await Promise.all([a.start(), b.start()]);
      expect(result.filter((s) => s.ready)).toHaveLength(1);
      expect(result.filter((s) => s.phase === "OWNERSHIP_UNRESOLVED")).toHaveLength(1);
    } finally {
      await a.stop();
      await b.stop();
    }
  });
  it("a newly created account during recovery enters the next inventory with valid creation-day evidence", async () => {
    const first = await seed();
    await freeze(first);
    await clock(AFTER);
    await service.recover();
    const added = await seed();
    await service.recover();
    expect((await states(added))[0]).toMatchObject({
      broker_trading_day: "2026-10-10",
      provenance: "PROVISIONING_VERIFIED",
    });
    expect((await authority(first))["status"]).toBe("OPEN");
  });
  it("conflicting legacy daily replay stays durable and blocks release", async () => {
    const id = await seed();
    await db.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
      VALUES($1,$2,'2026-10-10',9999,NULL,9999,9799.02,'EOD_MAX',$3,1)`,
      [randomUUID(), id, now],
    );
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect((await authority(id))["blocked_reason"]).toBe("DAILY_STATE_REPLAY_CONFLICT");
    expect((await counts(id))!.states).toBe(0);
  });
  it("one unresolved active account is quarantined while a verified account stays READY", async () => {
    const healthy = await seed();
    const unresolved = await seed();
    await position(unresolved);
    await clock(FREEZE);
    await service.recover();
    await clock(AFTER);
    const engine = runtime();
    try {
      const status = await engine.start();
      expect(status.ready).toBe(true);
      expect(status.phase).toBe("READY");
      expect(() => engine.executeAccountCommand(unresolved, () => Promise.resolve())).toThrow();
      await expect(
        engine.executeAccountCommand(healthy, () => Promise.resolve("healthy")),
      ).resolves.toBe("healthy");
    } finally {
      await engine.stop();
    }
  });
  it("competition retains its risk reference but cannot bypass the shared physical UTC fence", async () => {
    const id = await seed("COMPETITION");
    await db.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
      daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
      VALUES($1,$2,'2026-10-09',10000,10000,10000,9800,'BROKER_DAY_START_BALANCE',$3,1)`,
      [randomUUID(), id, now],
    );
    const original = await states(id);
    await freeze(id);
    await clock(AFTER);
    await service.recoverAccount(id);
    expect(await states(id)).toEqual(original);
    expect(await counts(id)).toEqual({ captures: 1, states: 0, outbox: 0 });
    const first = runtime();
    try {
      expect((await first.start()).ready).toBe(true);
    } finally {
      await first.stop();
    }
    await clock(new Date("2026-10-11T00:00:05Z"));
    const second = runtime();
    try {
      const status = await second.start();
      expect(status.phase).toBe("RECONCILIATION_FAILED");
      expect(status.reconciliationIssues.some((i) => i.tradingAccountId === id)).toBe(true);
    } finally {
      await second.stop();
    }
    expect(await states(id)).toEqual(original);
    expect((await counts(id))!.captures).toBe(1);
  });

  describe("PF-03 batched boundary recovery equals the per-account path", () => {
    const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
    type Kind =
      | "flat"
      | "equity"
      | "position-breach"
      | "position-profit"
      | "position-unquoted"
      | "position-unproven"
      | "funded"
      | "funded-breach"
      | "competition"
      | "permanent"
      | "blocked-midday"
      | "provisioning";
    const KINDS: readonly Kind[] = [
      "flat",
      "equity",
      "position-breach",
      "position-profit",
      "position-unquoted",
      "position-unproven",
      "funded",
      "funded-breach",
      "competition",
      "permanent",
      "blocked-midday",
      "provisioning",
    ];
    /** The pre-PF-03 path: one account per lane step through recoverAccount. */
    const oracle = () => new PostgresUtcRiskBoundary(db.client, () => true, 2, 1);
    /** Small batches so every stage crosses several batch boundaries. */
    const batched = () => new PostgresUtcRiskBoundary(db.client, () => true, 2, 4);

    async function openPosition(id: string, symbol: string, price: string, evidence = true) {
      const pid = randomUUID();
      await db.client.query(
        `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
        VALUES($1,$2,$3,'BUY',1,1,$4,$5,'OPEN',0)`,
        [pid, id, symbol, price, now],
      );
      if (evidence)
        await db.client.query(
          `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at)
          VALUES($1,$2,$3,'OPEN',$4,'BUY',1,$5,1000,$6,$6)`,
          [randomUUID(), id, pid, symbol, price, now],
        );
    }
    async function build(kind: Kind, quarantine: PostgresUtcRiskBoundary): Promise<string> {
      switch (kind) {
        case "flat": {
          const id = await seed();
          await withTransaction(db.client.pool, (tx) => mutate(tx, id, "150"));
          return id;
        }
        case "equity": {
          const id = await seed("CHALLENGE", "EOD_EQUITY");
          await withTransaction(db.client.pool, (tx) => mutate(tx, id, "-50.12345678"));
          return id;
        }
        case "position-breach": {
          const id = await seed();
          await openPosition(id, "EURUSD", "1.1");
          return id;
        }
        case "position-profit": {
          const id = await seed();
          await openPosition(id, "GBPUSD", "1.25");
          return id;
        }
        case "position-unquoted": {
          const id = await seed();
          await openPosition(id, "AUDUSD", "0.66");
          return id;
        }
        case "position-unproven": {
          const id = await seed();
          await openPosition(id, "EURUSD", "1.1", false);
          return id;
        }
        case "funded":
          return seed("FUNDED");
        case "funded-breach": {
          const id = await seed("FUNDED");
          await withTransaction(db.client.pool, (tx) => mutate(tx, id, "-250"));
          return id;
        }
        case "competition":
          return seed("COMPETITION");
        case "permanent": {
          const id = await seed();
          await db.client.query(
            "SELECT public.block_account_day($1,'PF03_PERMANENT_FIXTURE','2026-10-09',$2::jsonb)",
            [id, JSON.stringify({ permanent: true })],
          );
          return id;
        }
        case "blocked-midday": {
          const id = await seed();
          await quarantine.quarantine([
            { code: "DAILY_RISK_HISTORY_UNPROVEN", tradingAccountId: id, reason: "PF03_FIRST" },
            { code: "DRAWDOWN_STATE_MISSING", tradingAccountId: id, reason: "PF03_SECOND" },
          ]);
          return id;
        }
        case "provisioning":
          return seed("CHALLENGE", undefined, { recover: false });
      }
    }
    async function snapshot(id: string) {
      const row = (
        await db.client.query(
          `SELECT
          (SELECT to_jsonb(x) FROM (SELECT status,effective_day::text,starting_day::text,blocked_reason,diagnostic,
            fence_id IS NOT NULL AS fenced,fence_boundary,witnessed_at,frozen_balance::text,frozen_balance_version::text,
            frozen_exposure,frozen_rules FROM account_day_authorities WHERE trading_account_id=$1) x) AS authority,
          (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.broker_trading_day) FROM (SELECT broker_trading_day::text,
            reference_balance::text,reference_equity::text,daily_reference::text,daily_floor::text,reference_source,
            provenance,balance_version::text,equity_evidence,quote_evidence,rule_snapshot_version,captured_at
            FROM daily_risk_states WHERE trading_account_id=$1) s) AS states,
          (SELECT to_jsonb(d) FROM (SELECT drawdown_type,highest_balance::text,reference_balance::text,
            current_floor::text,version FROM drawdown_states WHERE trading_account_id=$1) d) AS drawdown,
          (SELECT to_jsonb(t) FROM (SELECT status,balance::text,version FROM trading_accounts WHERE id=$1) t) AS account,
          (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.trading_day) FROM (SELECT trading_day::text,closed_balance::text,
            balance_version::text,exposure,rules FROM risk_boundary_captures WHERE trading_account_id=$1) c) AS captures,
          (SELECT jsonb_agg(jsonb_build_object('type',event_type,'payload',payload) ORDER BY event_type,created_at)
            FROM outbox_messages WHERE aggregate_id=$1) AS outbox`,
          [id],
        )
      ).rows[0]!;
      return JSON.parse(JSON.stringify(row).replace(UUID, "<uuid>")) as unknown;
    }
    async function expectTwinsEqual(pairs: readonly (readonly [string, string, string])[]) {
      for (const [kind, a, b] of pairs) {
        expect({ kind, batched: await snapshot(b) }).toEqual({ kind, batched: await snapshot(a) });
      }
    }
    async function quotesAtMidnight() {
      await clock(MIDNIGHT);
      // Shared by both twins: one boundary quote per symbol.
      await quote({ symbol: "EURUSD", rawSymbol: "EURUSD", bid: "1.098", ask: "1.0981" });
      await quote({ symbol: "GBPUSD", rawSymbol: "GBPUSD", bid: "1.26", ask: "1.2601" });
    }

    it("PF03-EQ1 every stage of a mixed night writes the same per-account results as the per-account path", async () => {
      const old = oracle(),
        next = batched();
      const pairs: [Kind, string, string][] = [];
      for (const kind of KINDS) pairs.push([kind, await build(kind, old), await build(kind, next)]);
      const a = pairs.map(([, id]) => id),
        b = pairs.map(([, , id]) => id);
      await expectTwinsEqual(pairs);

      // Mid-day: provisioning only; everything else is proven a no-op by the plan.
      await old.recoverAccounts(a);
      await next.recoverAccounts(b);
      await expectTwinsEqual(pairs);
      expect(next.diagnostics).toMatchObject({
        accounts: KINDS.length,
        fallbackAccounts: 0,
        isolatedFailures: 0,
      });
      expect(next.diagnostics.skippedAccounts).toBeGreaterThan(0);

      // Inside the 120 s window: freeze, then an independent witness, in batches.
      await clock(FREEZE);
      await old.recoverAccounts(a);
      await next.recoverAccounts(b);
      await expectTwinsEqual(pairs);
      expect(next.diagnostics).toMatchObject({ fallbackAccounts: 0, isolatedFailures: 0 });
      expect(next.diagnostics.batchedAccounts).toBeGreaterThan(0);

      await quotesAtMidnight();
      await clock(AFTER);
      await old.recoverAccounts(a);
      await next.recoverAccounts(b);
      await expectTwinsEqual(pairs);
      expect(next.diagnostics).toMatchObject({ fallbackAccounts: 0, isolatedFailures: 0 });
      expect(next.diagnostics.batchedAccounts).toBeGreaterThan(0);
      // The fixture really covers the outcomes it names.
      const outcome = async (id: string) => (await authority(id))["blocked_reason"] as unknown;
      const ids = Object.fromEntries(pairs.map(([kind, , id]) => [kind, id]));
      expect(await outcome(ids["position-breach"]!)).toBe(
        "BOUNDARY_BREACH_RECONCILIATION_REQUIRED",
      );
      expect(await outcome(ids["position-unquoted"]!)).toBe("BOUNDARY_EQUITY_QUOTES_UNAVAILABLE");
      expect(await outcome(ids["position-unproven"]!)).toBe("BOUNDARY_POSITION_EVIDENCE_INVALID");
      expect(await outcome(ids["funded-breach"]!)).toBe(
        "FUNDED_STATIC_BREACH_RECONCILIATION_REQUIRED",
      );
      expect(await outcome(ids["permanent"]!)).toBe("PF03_PERMANENT_FIXTURE");
      for (const kind of ["flat", "equity", "position-profit", "funded", "competition"] as const)
        expect((await authority(ids[kind]!))["status"]).toBe("OPEN");
      expect((await authority(ids["blocked-midday"]!))["status"]).toBe("OPEN");
      expect((await authority(ids["provisioning"]!))["status"]).toBe("OPEN");

      // A replay of the same boundary changes nothing on either path.
      await old.recoverAccounts(a);
      await next.recoverAccounts(b);
      await expectTwinsEqual(pairs);
    });

    it("PF03-EQ6 inside the 130 s guard band but before the 120 s window, freeze writes nothing on either path", async () => {
      const old = oracle(),
        next = batched();
      const pairs: [Kind, string, string][] = [];
      for (const kind of ["flat", "equity", "position-profit", "funded", "competition"] as const)
        pairs.push([kind, await build(kind, old), await build(kind, next)]);
      const before = await Promise.all(pairs.map(([, , id]) => snapshot(id)));
      await clock(new Date(MIDNIGHT.getTime() - 125_000));
      await old.recoverAccounts(pairs.map(([, id]) => id));
      await next.recoverAccounts(pairs.map(([, , id]) => id));
      await expectTwinsEqual(pairs);
      // The plan routed every account to the batched freeze, and freeze_account_day returned NULL.
      expect(next.diagnostics).toMatchObject({
        accounts: pairs.length,
        skippedAccounts: 0,
        batchedAccounts: pairs.length,
        fallbackAccounts: 0,
      });
      expect(await Promise.all(pairs.map(([, , id]) => snapshot(id)))).toEqual(before);
      for (const [, , id] of pairs) expect((await authority(id))["status"]).toBe("OPEN");
    });

    it("PF03-EQ2 one account failing inside a capture batch is retried alone and quarantined; its batch commits", async () => {
      const old = oracle(),
        next = batched();
      const pairs: [string, string, string][] = [];
      for (let n = 0; n < 5; n++) pairs.push([`flat-${n}`, await seed(), await seed()]);
      const faulty = pairs[2]!;
      await clock(FREEZE);
      await old.recoverAccounts(pairs.map(([, id]) => id));
      await next.recoverAccounts(pairs.map(([, , id]) => id));
      await clock(AFTER);
      await db.client.query(
        `CREATE FUNCTION pf03_fail_daily_state() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.trading_account_id IN ('${faulty[1]}'::uuid,'${faulty[2]}'::uuid) THEN RAISE EXCEPTION 'PF03_ACCOUNT_FAILURE'; END IF;
          RETURN NEW; END $$`,
        [],
      );
      await db.client.query(
        "CREATE TRIGGER pf03_fail_daily_state BEFORE INSERT ON daily_risk_states FOR EACH ROW EXECUTE FUNCTION pf03_fail_daily_state()",
        [],
      );
      try {
        await old.recoverAccounts(pairs.map(([, id]) => id));
        await next.recoverAccounts(pairs.map(([, , id]) => id));
      } finally {
        await db.client.query("DROP TRIGGER pf03_fail_daily_state ON daily_risk_states", []);
        await db.client.query("DROP FUNCTION pf03_fail_daily_state()", []);
      }
      await expectTwinsEqual(pairs);
      expect((await authority(faulty[2]))["blocked_reason"]).toBe("BOUNDARY_TRANSACTION_FAILED");
      for (const [, , id] of pairs.filter((pair) => pair !== faulty))
        expect((await authority(id))["status"]).toBe("OPEN");
      // Only the failing account left the batch (savepoint), and it was quarantined alone.
      expect(next.diagnostics).toMatchObject({
        accounts: 5,
        batchedAccounts: 4,
        fallbackAccounts: 1,
        isolatedFailures: 1,
      });
    });

    it("PF03-EQ3 a failed release batch falls back to the per-account path for every account in it", async () => {
      const old = oracle(),
        next = batched();
      const pairs: [string, string, string][] = [];
      for (let n = 0; n < 4; n++) pairs.push([`flat-${n}`, await seed(), await seed()]);
      const faulty = pairs[1]!;
      await clock(FREEZE);
      await old.recoverAccounts(pairs.map(([, id]) => id));
      await next.recoverAccounts(pairs.map(([, , id]) => id));
      await clock(AFTER);
      await db.client.query(
        `CREATE FUNCTION pf03_fail_release() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.status='OPEN' AND NEW.trading_account_id IN ('${faulty[1]}'::uuid,'${faulty[2]}'::uuid) THEN RAISE EXCEPTION 'PF03_RELEASE_FAILURE'; END IF;
          RETURN NEW; END $$`,
        [],
      );
      await db.client.query(
        "CREATE TRIGGER pf03_fail_release BEFORE UPDATE ON account_day_authorities FOR EACH ROW EXECUTE FUNCTION pf03_fail_release()",
        [],
      );
      try {
        await old.recoverAccounts(pairs.map(([, id]) => id));
        await next.recoverAccounts(pairs.map(([, , id]) => id));
      } finally {
        await db.client.query("DROP TRIGGER pf03_fail_release ON account_day_authorities", []);
        await db.client.query("DROP FUNCTION pf03_fail_release()", []);
      }
      await expectTwinsEqual(pairs);
      expect((await authority(faulty[2]))["blocked_reason"]).toBe("BOUNDARY_TRANSACTION_FAILED");
      expect(next.diagnostics).toMatchObject({ fallbackAccounts: 4, isolatedFailures: 1 });
    });

    it("PF03-EQ4 batched quarantine keeps the first diagnostic and fails at the same issue as before", async () => {
      const old = oracle(),
        next = batched();
      const a = await seed(),
        b = await seed();
      const missing = randomUUID();
      const issues = (id: string) => [
        { code: "DAILY_RISK_HISTORY_UNPROVEN" as const, tradingAccountId: id, reason: "FIRST" },
        { code: "DRAWDOWN_STATE_MISSING" as const, tradingAccountId: id },
        { code: "DAILY_RISK_STATE_MISSING" as const, tradingAccountId: missing },
      ];
      await expect(old.quarantine(issues(a))).rejects.toThrow("ACCOUNT_DAY_AUTHORITY_MISSING");
      await expect(next.quarantine(issues(b))).rejects.toThrow("ACCOUNT_DAY_AUTHORITY_MISSING");
      await expectTwinsEqual([["quarantine", a, b]]);
      expect((await authority(b))["blocked_reason"]).toBe("FIRST");
    });

    it("PF03-EQ5 batch mode stops on a shared connection failure and after ownership loss", async () => {
      for (let n = 0; n < 9; n++) await seed();
      const sharedFailure = Object.create(db.client, {
        query: {
          value: (sql: string, params: unknown[]) =>
            sql.includes("pf03-plan")
              ? Promise.reject(Object.assign(new Error("DB unavailable"), { code: "08006" }))
              : db.client.query(sql, params),
        },
      }) as typeof db.client;
      const failing = new PostgresUtcRiskBoundary(sharedFailure, () => true, 2, 4);
      await expect(failing.recover()).rejects.toThrow("UTC_BOUNDARY_BATCH_INCOMPLETE");
      expect(failing.diagnostics).toMatchObject({ failed: true, fallbackAccounts: 0 });

      let owned = true,
        plans = 0;
      const losing = Object.create(db.client, {
        query: {
          value: (sql: string, params: unknown[]) => {
            if (sql.includes("pf03-plan")) {
              plans++;
              owned = false;
            }
            return db.client.query(sql, params);
          },
        },
      }) as typeof db.client;
      await clock(FREEZE);
      await expect(
        new PostgresUtcRiskBoundary(losing, () => owned, 1, 4).recover(),
      ).rejects.toThrow("UTC_BOUNDARY_BATCH_INCOMPLETE");
      expect(plans).toBe(1);
      // Nothing was frozen after ownership was lost.
      const frozen = await db.client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM account_day_authorities WHERE status='FROZEN'",
        [],
      );
      expect(frozen.rows[0]!.n).toBe(0);
    });
  });
});
