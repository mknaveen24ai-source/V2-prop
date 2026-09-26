import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AccountOperationsService } from "./account-operations.service.js";

const userId = "82000000-0000-4000-8000-000000000001";
const pendingAccountId = "82000000-0000-4000-8000-000000000002";
const activeAccountId = "82000000-0000-4000-8000-000000000003";
const actorId = "82000000-0000-4000-8000-000000000004";
const sessionId = "82000000-0000-4000-8000-000000000005";
const now = new Date("2026-09-23T08:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Admin account operations against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let service: AccountOperationsService;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new AccountOperationsService({
      database: database.client,
    } as unknown as RuntimeClients);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,8201,'account.owner@example.test','Account.Owner@example.test','ACTIVE',$2,$2)`,
      [userId, now],
    );
    for (const [id, publicId, status, createdAt] of [
      [pendingAccountId, "PZ-PENDING-8201", "PENDING", now],
      [activeAccountId, "PZ-ACTIVE-8201", "ACTIVE", new Date(now.getTime() + 1_000)],
    ] as const) {
      await database.client.query(
        `INSERT INTO trading_accounts
           (id,user_id,public_account_id,purpose,currency,starting_balance,balance,
            equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,
            status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
         VALUES ($1,$2,$3,'CHALLENGE','USD','5000.00000000','5100.00000000',
                 '5090.00000000','-10.00000000','100.00000000','25.00000000',$4,
                 '{"adminNoteSecret":"must-not-leak"}'::jsonb,3,$5,$5,
                 CASE WHEN $4='ACTIVE' THEN $5::timestamptz ELSE NULL END,7)`,
        [id, userId, publicId, status, createdAt],
      );
    }
    await database.client.query(
      `INSERT INTO orders
         (id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
          requested_price,status,created_at,version)
       VALUES ('82000000-0000-4000-8000-000000000006',$1,'pending-admin-view','LIMIT',
               'BUY','EURUSD','0.10000000','1.10000000','PENDING',$2,0)`,
      [activeAccountId, now],
    );
    await database.client.query(
      `INSERT INTO account_events
         (id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
       VALUES ('82000000-0000-4000-8000-000000000007',$1,1,'ACCOUNT_ACTIVATED',
               '{"privateEvidence":"must-not-leak"}'::jsonb,$2,$2)`,
      [activeAccountId, now],
    );
    await database.client.query(
      `INSERT INTO daily_risk_states
         (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
          daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES ('82000000-0000-4000-8000-000000000008',$1,'2026-09-23','5100.00000000',
               '5090.00000000','5100.00000000','4845.00000000','BROKER_DAY_START_BALANCE',$2,3)`,
      [activeAccountId, now],
    );
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       VALUES ('82000000-0000-4000-8000-000000000009','AccountReferenced',
               'FundedAccount','82000000-0000-4000-8000-000000000010',$1::jsonb,$2,$2,0)`,
      [JSON.stringify({ tradingAccountId: activeAccountId }), now],
    );
    await database.client.query(
      `INSERT INTO idempotency_records
         (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,
          response_snapshot,created_at,updated_at)
       VALUES ('CLOSE_POSITION',$1,'SYSTEM',$2,'account-operations-fixture','COMPLETED',
               $3::jsonb,$4,$4)`,
      [
        `${activeAccountId}:account-operations-fixture`,
        activeAccountId,
        JSON.stringify({ accountId: activeAccountId }),
        now,
      ],
    );
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("returns real filtered records and bounded durable detail without raw snapshots", async () => {
    const page = await service.list({
      query: "account.owner",
      status: "ACTIVE",
      limit: 25,
      offset: 0,
    });
    expect(page).toMatchObject({
      pagination: { limit: 25, offset: 0, hasMore: false },
      items: [
        {
          id: activeAccountId,
          publicAccountId: "PZ-ACTIVE-8201",
          activity: { pendingOrders: "1", openPositions: "0", executions: "0" },
        },
      ],
    });

    const detail = await service.detail(activeAccountId);
    expect(detail).toMatchObject({
      account: {
        id: activeAccountId,
        balance: "5100.00000000",
        equitySnapshot: "5090.00000000",
        ruleSnapshotVersion: 3,
      },
      counts: {
        orders: "1",
        pending_orders: "1",
        account_events: "1",
        outbox_messages: "1",
        idempotency_records: "1",
      },
      risk: {
        daily: { brokerTradingDay: "2026-09-23", dailyFloor: "4845.00000000" },
      },
    });
    expect(detail.orders).toHaveLength(1);
    expect(detail.events).toEqual([
      expect.objectContaining({ type: "ACCOUNT_ACTIVATED", sequence: "1" }),
    ]);
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain("must-not-leak");
    expect(serialized).not.toContain("privateEvidence");
    expect(serialized).not.toContain('"ruleSnapshot":');
  });

  it("audits previews and never turns a stale preview into a delete command", async () => {
    const context = {
      actorId,
      actorRole: "SUPER_ADMIN" as const,
      sessionId,
      requestId: "request-account-preview",
      correlationId: "correlation-account-preview",
    };
    const safe = await service.deletionPreview(
      pendingAccountId,
      context,
      "Confirm disposable account dependencies",
    );
    expect(safe).toMatchObject({
      hardDeleteAllowed: true,
      recommendedAction: "HARD_DELETE_ALLOWED",
      executionSupported: false,
      previewOnly: true,
    });

    const blocked = await service.deletionPreview(
      activeAccountId,
      context,
      "Review live trading dependencies",
    );
    expect(blocked).toMatchObject({
      hardDeleteAllowed: false,
      tradingHistory: true,
      auditHistory: true,
      openTradingState: true,
      recommendedAction: "DENIED",
      executionSupported: false,
    });
    expect(blocked.blockingDependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "orders", count: "1" }),
        expect.objectContaining({ key: "account_events", count: "1" }),
        expect.objectContaining({ key: "daily_risk_states", count: "1" }),
        expect.objectContaining({ key: "outbox_messages", count: "1" }),
        expect.objectContaining({ key: "idempotency_records", count: "1" }),
      ]),
    );

    const events = await database.client.query<
      { event_type: string; metadata: Record<string, unknown> } & Record<string, unknown>
    >(
      `SELECT event_type,metadata FROM security_events
        WHERE event_type='TRADING_ACCOUNT_DELETE_PREVIEWED'
        ORDER BY created_at`,
      [],
    );
    expect(events.rows).toHaveLength(2);
    expect(events.rows[1]?.metadata).toMatchObject({
      reason: "Review live trading dependencies",
      target: { type: "TRADING_ACCOUNT", id: activeAccountId },
      requestId: "request-account-preview",
    });
    expect(
      await database.client.query("SELECT id FROM trading_accounts WHERE id=$1", [activeAccountId]),
    ).toMatchObject({
      rowCount: 1,
    });
  });
});
