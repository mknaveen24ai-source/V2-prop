import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AdminAnalyticsService } from "./admin-analytics.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const USER_ID = "81000000-0000-4000-8000-000000000001";
const PRODUCT_ID = "81000000-0000-4000-8000-000000000002";
const CHECKOUT_ID = "81000000-0000-4000-8000-000000000003";
const ACCOUNT_ID = "81000000-0000-4000-8000-000000000004";
const WIN_POSITION_ID = "81000000-0000-4000-8000-000000000005";
const LOSS_POSITION_ID = "81000000-0000-4000-8000-000000000006";
const INCOMPLETE_GROSS_POSITION_ID = "81000000-0000-4000-8000-000000000013";
const INCOMPLETE_NET_POSITION_ID = "81000000-0000-4000-8000-000000000016";

function values(result: Awaited<ReturnType<AdminAnalyticsService["read"]>>) {
  return Object.fromEntries(
    result.groups.flatMap((group) => group.metrics.map((metric) => [metric.id, metric.value])),
  );
}

describe("Admin analytics against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let service: AdminAnalyticsService;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new AdminAnalyticsService({ database: database.client } as unknown as RuntimeClients);
  }, 30_000);

  afterAll(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("executes the complete catalog without inventing values on an empty durable store", async () => {
    const result = await service.read(
      { from: "2026-09-01", to: "2026-09-03" },
      new Date("2026-09-03T12:00:00.000Z"),
    );

    expect(result.metricCount).toBeGreaterThanOrEqual(100);
    expect(result.series.daily).toHaveLength(3);
    expect(result.breakdowns.tradingBySymbol).toEqual([]);
    const metrics = result.groups.flatMap((group) => group.metrics);
    expect(metrics).toHaveLength(result.metricCount);
    expect(metrics.find((metric) => metric.id === "registered_traders")).toMatchObject({
      value: "0",
      status: "AVAILABLE",
    });
    expect(metrics.find((metric) => metric.id === "trade_win_rate")).toMatchObject({
      value: null,
      status: "NO_DATA",
    });
    expect(metrics.find((metric) => metric.id === "profit_factor")).toMatchObject({
      value: null,
      status: "NOT_APPLICABLE",
    });
  });

  it("counts settled orders and closed position lifecycles exactly once", async () => {
    const occurredAt = new Date("2026-09-02T12:00:00.000Z");
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,810001,'analytics@example.test','analytics@example.test','ACTIVE',$2,$2)`,
      [USER_ID, occurredAt],
    );
    await database.client.query(
      `INSERT INTO challenge_products
         (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,
          base_price,currency,status,created_at,updated_at)
       VALUES ($1,NULL,NULL,1,'ONE_STEP',5000,80,'USD','ACTIVE',$2,$2)`,
      [PRODUCT_ID, occurredAt],
    );
    await insertChallengeCheckoutFixture(database, {
      checkoutId: CHECKOUT_ID,
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      productSnapshot: { fixture: "analytics" },
      unitBaseAmount: "100.00000000",
      unitDiscountAmount: "20.00000000",
      unitFinalAmount: "80.00000000",
      createdAt: occurredAt,
    });
    await database.client.query(
      `UPDATE challenge_checkouts
          SET quantity=2,total_base_amount=200,total_discount_amount=40,total_final_amount=160
        WHERE id=$1`,
      [CHECKOUT_ID],
    );
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,source,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at)
       VALUES ($1,'ORDER-ANALYTICS',$2,'PURCHASE',$3,$4,'{}'::jsonb,
               100,20,80,'USD','NONE','COMPLETED',$5,$5,$5)`,
      ["81000000-0000-4000-8000-000000000007", CHECKOUT_ID, USER_ID, PRODUCT_ID, occurredAt],
    );
    await database.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,
          status,provider,confirmed_at,created_at,updated_at)
       VALUES ($1,'PAY-ANALYTICS','payment-analytics',$2,'CHALLENGE_PURCHASE',$3,'BTC',
               'CONFIRMED','TEST',$4,$4,$4)`,
      ["81000000-0000-4000-8000-000000000008", USER_ID, CHECKOUT_ID, occurredAt],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,
          created_at,updated_at,activated_at)
       VALUES ($1,$2,'ACC-ANALYTICS','CHALLENGE','USD',5000,5020,5020,0,20,'ACTIVE',
               '{}'::jsonb,1,$3,$3,$3)`,
      [ACCOUNT_ID, USER_ID, occurredAt],
    );
    await database.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
          opened_at,closed_at,status)
       VALUES
         ($1,$3,'EURUSD','BUY',1,0,1.1,$4::timestamptz-INTERVAL '2 hours',$4,'CLOSED'),
         ($2,$3,'EURUSD','SELL',1,0,1.1,$4::timestamptz-INTERVAL '1 hour',$4,'CLOSED'),
         ($5,$3,'EURUSD','BUY',1,0,1.1,$4::timestamptz-INTERVAL '30 minutes',$4,'CLOSED'),
         ($6,$3,'EURUSD','BUY',1,0,1.1,$4::timestamptz-INTERVAL '15 minutes',$4,'CLOSED')`,
      [
        WIN_POSITION_ID,
        LOSS_POSITION_ID,
        ACCOUNT_ID,
        occurredAt,
        INCOMPLETE_GROSS_POSITION_ID,
        INCOMPLETE_NET_POSITION_ID,
      ],
    );
    await database.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,
          commission,swap,gross_realized_pnl,net_realized_pnl,executed_at,created_at)
       VALUES
         ($1,$5,$6,'PARTIAL_CLOSE','EURUSD','SELL',0.5,1.2,1,1,12,10,$8::timestamptz-INTERVAL '1 hour',$8::timestamptz-INTERVAL '1 hour'),
         ($2,$5,$6,'CLOSE','EURUSD','SELL',0.5,1.2,1,1,22,20,$8,$8),
         ($3,$5,$7,'SL','EURUSD','BUY',1,1.2,1,1,-8,-10,$8,$8),
         ($4,$5,$6,'OPEN','EURUSD','BUY',1,1.1,0,0,NULL,NULL,$8::timestamptz-INTERVAL '2 hours',$8::timestamptz-INTERVAL '2 hours'),
         ($9,$5,$10,'CLOSE','EURUSD','SELL',1,1.2,1,1,NULL,5,$8,$8),
         ($11,$5,$12,'CLOSE','EURUSD','SELL',1,1.2,1,1,9,NULL,$8,$8)`,
      [
        "81000000-0000-4000-8000-000000000009",
        "81000000-0000-4000-8000-000000000010",
        "81000000-0000-4000-8000-000000000011",
        "81000000-0000-4000-8000-000000000012",
        ACCOUNT_ID,
        WIN_POSITION_ID,
        LOSS_POSITION_ID,
        occurredAt,
        "81000000-0000-4000-8000-000000000014",
        INCOMPLETE_GROSS_POSITION_ID,
        "81000000-0000-4000-8000-000000000017",
        INCOMPLETE_NET_POSITION_ID,
      ],
    );
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at)
       VALUES ($1,'ANALYTICS_FIXTURE','TEST',$2,'{}'::jsonb,$3,$3)`,
      ["81000000-0000-4000-8000-000000000015", ACCOUNT_ID, new Date("2026-09-03T11:00:00.000Z")],
    );

    const result = await service.read(
      { from: "2026-09-01", to: "2026-09-03" },
      new Date("2026-09-03T12:00:00.000Z"),
    );
    expect(values(result)).toMatchObject({
      registered_traders: "1",
      gross_settled_sales: "80.00000000",
      paid_order_count: "1",
      paid_provisioning_failed: "1",
      closed_trades: "3",
      winning_trades: "2",
      losing_trades: "1",
      trade_win_rate: "66.67",
      gross_trading_profit: "34.00000000",
      gross_trading_loss: "8.00000000",
      net_closed_pnl: "25.00000000",
      profit_factor: "3.5000",
      oldest_pending_outbox_seconds: "3600.00",
    });
    expect(result.breakdowns.tradingBySymbol).toEqual([
      {
        symbol: "EURUSD",
        closedTrades: "3",
        netClosedPnl: "25.00000000",
        winRate: "66.67",
      },
    ]);
    expect(result.series.daily.find((row) => row.date === "2026-09-02")).toMatchObject({
      grossSettledSales: "80.00000000",
      netClosedPnl: "25.00000000",
      riskBreaches: "0",
    });

    await database.client.query(
      `UPDATE trade_executions
          SET gross_realized_pnl=NULL
        WHERE execution_type IN ('CLOSE','PARTIAL_CLOSE','SL','TP','LIQUIDATION')`,
      [],
    );
    const resultWithoutGrossEvidence = await service.read(
      { from: "2026-09-01", to: "2026-09-03" },
      new Date("2026-09-03T12:00:00.000Z"),
    );
    for (const metricId of ["gross_trading_profit", "gross_trading_loss"]) {
      expect(
        resultWithoutGrossEvidence.groups
          .flatMap((group) => group.metrics)
          .find((metric) => metric.id === metricId),
      ).toMatchObject({ value: null, status: "NO_DATA" });
    }
  });

  it("cohorts support reopen rates on terminal transitions inside the window", async () => {
    const supportUser = "81000000-0000-4000-8000-000000000020";
    const ticketOne = "81000000-0000-4000-8000-000000000021";
    const ticketTwo = "81000000-0000-4000-8000-000000000022";
    const ticketThree = "81000000-0000-4000-8000-000000000023";
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,810002,'support-analytics@example.test','support-analytics@example.test',
               'ACTIVE','2026-08-30T00:00:00Z','2026-09-02T00:00:00Z')`,
      [supportUser],
    );
    await database.client.query(
      `INSERT INTO support_tickets
         (id,public_ticket_id,user_id,category,priority,status,subject,created_at,updated_at,resolved_at)
       VALUES
         ($1,'TICKET-ANALYTICS-1',$4,'PAYMENT','NORMAL','OPEN','Reopened ticket',
          '2026-09-01T08:00:00Z','2026-09-02T11:00:00Z','2026-09-02T10:00:00Z'),
         ($2,'TICKET-ANALYTICS-2',$4,'KYC','NORMAL','RESOLVED','Terminal ticket',
          '2026-09-01T08:00:00Z','2026-09-02T10:00:00Z','2026-09-02T10:00:00Z'),
         ($3,'TICKET-ANALYTICS-3',$4,'PAYOUT','NORMAL','OPEN','Prior cohort reopen',
          '2026-08-29T08:00:00Z','2026-09-02T11:00:00Z','2026-08-31T10:00:00Z')`,
      [ticketOne, ticketTwo, ticketThree, supportUser],
    );
    await database.client.query(
      `INSERT INTO ticket_status_events
         (id,ticket_id,from_status,to_status,actor_type,created_at)
       VALUES
         ('81000000-0000-4000-8000-000000000024',$1,'OPEN','RESOLVED','SYSTEM','2026-09-02T10:00:00Z'),
         ('81000000-0000-4000-8000-000000000025',$1,'RESOLVED','OPEN','SYSTEM','2026-09-02T11:00:00Z'),
         ('81000000-0000-4000-8000-000000000026',$2,'OPEN','RESOLVED','SYSTEM','2026-09-02T10:00:00Z'),
         ('81000000-0000-4000-8000-000000000027',$3,'OPEN','RESOLVED','SYSTEM','2026-08-31T10:00:00Z'),
         ('81000000-0000-4000-8000-000000000028',$3,'RESOLVED','OPEN','SYSTEM','2026-09-02T11:00:00Z')`,
      [ticketOne, ticketTwo, ticketThree],
    );

    const result = await service.read(
      { from: "2026-09-01", to: "2026-09-03" },
      new Date("2026-09-03T12:00:00.000Z"),
    );

    expect(values(result)).toMatchObject({
      reopened_support_rate: "50.00",
      open_support_cases: "2",
      support_payment_cases: "1",
      support_kyc_cases: "1",
      support_payout_cases: "0",
    });
  });
  it("shows account projections and excludes unconfirmed payments from all revenue views", async () => {
    const filters = { from: "2026-09-01", to: "2026-09-03" };
    const before = await service.read(filters, new Date("2026-09-03T12:00:00Z"));
    expect(values(before)).toMatchObject({
      new_accounts: "1",
      closed_accounts: "0",
      failed_accounts: "0",
      recorded_liquidations: "0",
    });
    expect(before.breakdowns.salesByAccountSize).toEqual([
      { accountSize: null, sales: "1", revenue: "80.00000000" },
    ]);
    await database.client.query(
      "UPDATE payments SET status='CONFIRMING' WHERE challenge_checkout_id=$1",
      [CHECKOUT_ID],
    );
    const after = await service.read(filters, new Date("2026-09-03T12:00:00Z"));
    expect(values(after)).toMatchObject({
      gross_settled_sales: "0",
      paid_order_count: "0",
      average_order_value: null,
    });
    expect(after.breakdowns.salesByAccountSize).toEqual([]);
    expect(after.series.daily.every((row) => row.grossSettledSales === "0")).toBe(true);
  });
});
