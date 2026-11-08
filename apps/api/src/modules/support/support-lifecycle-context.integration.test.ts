/**
 * Phase 8 (V34 Support privacy, V33 accounts page): the Support ticket context carries a safe,
 * read-only lifecycle projection gated by `context.user.read`, and the Trader accounts page carries
 * the owner's lifecycle result. PostgreSQL, isolated database.
 */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { processDueLifecycle } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { seedRollingPayoutFixture } from "../payouts/infrastructure/payout-rolling-test-fixtures.js";
import { TradingService } from "../trading/application/trading.service.js";
import type { EngineTradingClient } from "../trading/infrastructure/engine-trading.client.js";
import { SupportWorkspaceService } from "./application/support-workspace.service.js";

const NOW = new Date("2026-11-03T12:00:00.000Z");

function keysDeep(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysDeep(item, out));
  else if (value !== null && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      out.add(key);
      keysDeep(item, out);
    }
  return out;
}

describe("Support lifecycle context and Trader accounts lifecycle (PostgreSQL)", () => {
  let db: IsolatedTestDatabase;
  let support: SupportWorkspaceService;
  let trading: TradingService;
  let fixture: Awaited<ReturnType<typeof seedRollingPayoutFixture>>;
  let agentId: string;
  let ticketId: string;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    const clients = { database: db.client } as unknown as RuntimeClients;
    support = new SupportWorkspaceService(clients);
    trading = new TradingService(clients, {} as unknown as EngineTradingClient);
  }, 60_000);
  beforeEach(async () => {
    fixture = await seedRollingPayoutFixture(db);
    const teamId = randomUUID();
    agentId = randomUUID();
    await db.client.query(
      "INSERT INTO support_teams (id,name,active,created_at,updated_at) VALUES ($1,$2,true,$3,$3)",
      [teamId, `Team ${teamId}`, NOW],
    );
    await db.client.query(
      `INSERT INTO support_agents (id,email_normalized,email_original,display_name,team_id,status,token_version,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Agent',$3,'ACTIVE',1,$4,$4,0)`,
      [agentId, `${agentId}@support.example.test`, teamId, NOW],
    );
    ticketId = (
      await support.createTraderTicket({
        userId: fixture.userId,
        category: "ACCOUNT",
        subject: "Why is my account blocked",
        description: "Please explain the lifecycle state.",
        clientMessageId: randomUUID(),
      })
    ).id;
  }, 30_000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });

  async function insertUnmapped(publicId: string) {
    await db.client.query(
      `INSERT INTO trading_accounts
        (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,
         realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,'CHALLENGE','USD',10000,10000,10000,0,0,0,'ACTIVE','{}',1,clock_timestamp(),clock_timestamp(),0)`,
      [randomUUID(), fixture.userId, publicId],
    );
  }
  async function expire() {
    const at = (
      await db.client.query<{ at: Date }>(
        "SELECT paid_through+interval '1 second' AS at FROM weekly_subscriptions WHERE funded_account_id=$1",
        [fixture.fundedAccountId],
      )
    ).rows[0]!.at;
    await setDatabaseRiskClock(db, at);
    await processDueLifecycle(db.client.pool, fixture.lifecycleId);
  }
  const counts = async () =>
    (
      await db.client.query(
        `SELECT (SELECT count(*)::text FROM outbox_messages) AS outbox,
                (SELECT count(*)::text FROM account_lifecycle_holds) AS holds,
                (SELECT count(*)::text FROM admin_audit_events) AS audits,
                (SELECT version::text FROM account_lifecycles WHERE id=$1) AS version`,
        [fixture.lifecycleId],
      )
    ).rows[0];

  it("returns no lifecycle context without context.user.read (no lookup, no PII)", async () => {
    const denied = await support.supportTicket(agentId, ticketId, false);
    expect(denied.accountLifecycles).toBeNull();
    expect(await support.supportAccountLifecycles(agentId, ticketId, false)).toBeNull();
    expect(JSON.stringify(denied)).not.toContain(fixture.tradingAccountId);
  });

  it("serves a safe read-only projection: explanations and deadlines, no ids, permissions or evidence", async () => {
    const before = await counts();
    const detail = await support.supportTicket(agentId, ticketId, true);
    expect(await counts()).toEqual(before);
    const context = detail.accountLifecycles!;
    expect(context.items).toHaveLength(1);
    const [item] = context.items;
    expect(item!.accountLabel).toMatch(/^Funded /);
    expect(item!.result).toMatchObject({
      model: "ROLLING",
      lifecycle: {
        state: "OPEN",
        coverage: "ACTIVE",
        holdReasons: [],
        liquidation: { required: false, state: null, reason: null },
        terminal: null,
        nextAssistance: "NONE",
      },
    });
    const keys = keysDeep(context);
    for (const forbidden of [
      "sourceId",
      "permissions",
      "canRequestPayout",
      "canOpenExposure",
      "weeklyPrice",
      "lifecycleId",
      "accountId",
      "subscription",
      "holds",
      "version",
      "serverNow",
    ])
      expect(keys.has(forbidden)).toBe(false);
    const text = JSON.stringify(context);
    for (const id of [
      fixture.lifecycleId,
      fixture.tradingAccountId,
      fixture.fundedAccountId,
      fixture.userId,
    ])
      expect(text).not.toContain(id);
  });

  it("explains an expired subscription hold and liquidation without offering any action", async () => {
    await expire();
    const context = (await support.supportAccountLifecycles(agentId, ticketId, true))!;
    const lifecycle = (context.items[0]!.result as { lifecycle: Record<string, unknown> })
      .lifecycle;
    expect(lifecycle).toMatchObject({
      state: "OPEN",
      coverage: "EXPIRED",
      holdReasons: ["SUBSCRIPTION_EXPIRY"],
    });
    expect(["EXPLAIN_LIQUIDATION", "EXPLAIN_HOLD"]).toContain(lifecycle["nextAssistance"]);
    expect(lifecycle["liquidation"]).toMatchObject({ reason: "SUBSCRIPTION_EXPIRY" });
  });

  it("paginates a customer with many accounts by opaque cursor and refuses a forged cursor", async () => {
    for (const id of ["PV-AAA1", "PV-AAA2", "PV-AAA3"]) await insertUnmapped(id);
    const first = (await support.supportAccountLifecycles(agentId, ticketId, true, { limit: 2 }))!;
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = (await support.supportAccountLifecycles(agentId, ticketId, true, {
      limit: 2,
      cursor: first.nextCursor,
    }))!;
    const ids = [...first.items, ...second.items].map((item) => item.publicAccountId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(4);
    expect(second.nextCursor).toBeNull();
    const models = [...first.items, ...second.items].map((item) => item.result.model).sort();
    expect(models).toEqual(["LEGACY", "LEGACY", "LEGACY", "ROLLING"]);
    await expect(
      support.supportAccountLifecycles(agentId, ticketId, true, { cursor: "not-a-valid-cursor!" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("hides a ticket outside the agent's visibility before any lifecycle read", async () => {
    await expect(
      support.supportAccountLifecycles(randomUUID(), ticketId, true),
    ).rejects.toMatchObject({ code: "SUPPORT_AGENT_NOT_FOUND" });
  });

  it("adds the owner's lifecycle to the Trader accounts page without changing existing keys", async () => {
    await insertUnmapped("PV-LEGACY1");
    const before = await counts();
    const accounts = await trading.listAccounts(fixture.userId);
    expect(await counts()).toEqual(before);
    const funded = accounts.find((a) => a["publicAccountId"] !== "PV-LEGACY1")!;
    expect(funded).toMatchObject({
      purpose: "FUNDED",
      lifecycle: {
        model: "ROLLING",
        lifecycle: { lifecycleId: fixture.lifecycleId, state: "OPEN" },
      },
    });
    expect(accounts.find((a) => a["publicAccountId"] === "PV-LEGACY1")).toMatchObject({
      lifecycle: { model: "LEGACY", lifecycle: null },
    });
    for (const key of [
      "publicAccountId",
      "purpose",
      "status",
      "currency",
      "accountSize",
      "context",
      "capabilities",
    ])
      expect(funded).toHaveProperty(key);
    expect(await trading.listAccounts(randomUUID())).toEqual([]);
  });
});
