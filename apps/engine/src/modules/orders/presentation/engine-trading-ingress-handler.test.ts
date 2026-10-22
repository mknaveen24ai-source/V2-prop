import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { internalServiceAuthorization } from "@propfirm/shared/auth";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineRuntimeStatus } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import { EngineHotState } from "../../runtime/domain/index.js";
import { OrderCommandError } from "../application/index.js";
import type { OrderRecord, PlaceOrderCommand } from "../domain/index.js";
import { createEngineTradingIngressHandler } from "./engine-trading-ingress-handler.js";

const SECRET = "internal-service-secret";
const USER_ID = "20000000-0000-4000-8000-000000000001";
const OTHER_USER_ID = "30000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-09-17T12:00:00.000Z");

function order(command: PlaceOrderCommand): OrderRecord {
  return Object.freeze({
    id: "40000000-0000-4000-8000-000000000001",
    accountId: command.accountId,
    clientCommandId: command.clientCommandId,
    orderType: command.orderType,
    side: command.side,
    symbol: command.symbol,
    requestedVolume: command.requestedVolume,
    requestedPrice: command.requestedPrice ?? null,
    stopLoss: command.stopLoss ?? null,
    takeProfit: command.takeProfit ?? null,
    status: command.orderType === "MARKET" ? "ACCEPTED" : "PENDING",
    createdAt: NOW,
    activatedAt: null,
    triggeredAt: null,
    filledAt: null,
    cancelledAt: null,
    rejectedAt: null,
    rejectionCode: null,
    version: 0n,
  });
}

interface Harness {
  readonly server: Server;
  readonly origin: string;
  readonly place: ReturnType<typeof vi.fn>;
  readonly cancel: ReturnType<typeof vi.fn>;
  readonly modify: ReturnType<typeof vi.fn>;
}

const active = new Set<Server>();

async function harness(): Promise<Harness> {
  const owner = { ...createHydratedAccountFixture("account-1"), userId: USER_ID };
  const other = { ...createHydratedAccountFixture("account-2"), userId: OTHER_USER_ID };
  const runtime = {
    hotState: new EngineHotState({ accounts: [owner, other], hydratedAt: NOW }),
    status: (): EngineRuntimeStatus => ({
      phase: "READY",
      ready: true,
      recovery: "COMPLETE",
      realtimeReady: true,
      instanceId: "engine-test",
      ownershipMode: "SINGLE",
      databaseHealthy: true,
      accountCount: 2,
      positionCount: 0,
      pendingOrderCount: 0,
      acceptedOrderCount: 0,
      symbolCount: 0,
      reconciliationIssues: [],
    }),
  };
  const place = vi.fn((command: PlaceOrderCommand) => Promise.resolve(order(command)));
  const cancel = vi.fn(({ accountId, orderId }: { accountId: string; orderId: string }) =>
    Promise.resolve({
      ...order({
        accountId,
        clientCommandId: "cancelled-command",
        orderType: "LIMIT",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
        requestedPrice: "1.1",
      }),
      id: orderId,
      status: "CANCELLED" as const,
      cancelledAt: NOW,
      version: 1n,
    }),
  );
  const modify = vi.fn().mockResolvedValue({
    positionId: "position-1",
    stopLoss: null,
    takeProfit: "1.2",
    positionVersion: "1",
    replayed: false,
  });
  const handler = createEngineTradingIngressHandler({
    protection: { modify },
    runtime,
    orders: { place, cancel },
    snapshots: {
      riskFreshness: () => ({ riskAvailability: "AVAILABLE", riskAsOf: NOW.toISOString() }),
    },
    internalAuthSecret: SECRET,
  });
  const server = createServer(handler);
  active.add(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { server, origin: `http://127.0.0.1:${address.port}`, place, cancel, modify };
}

async function stop(server: Server): Promise<void> {
  active.delete(server);
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
}

afterEach(async () => {
  await Promise.all([...active].map(stop));
});

async function post(
  test: Harness,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return fetch(`${test.origin}${path}`, {
    method: "POST",
    headers: {
      authorization: internalServiceAuthorization(SECRET),
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("Engine trading ingress", () => {
  it.each([
    ["MARKET", undefined, "ACCEPTED"],
    ["LIMIT", "1.1", "PENDING"],
    ["STOP", "1.2", "PENDING"],
  ] as const)("routes a valid %s command into OrderService", async (orderType, price, status) => {
    const test = await harness();
    const response = await post(test, "/internal/v1/trading/orders", {
      userId: USER_ID,
      accountId: "account-1",
      clientCommandId: `command-${orderType}`,
      orderType,
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1.00000000",
      ...(price === undefined ? {} : { requestedPrice: price }),
    });

    expect(response.status).toBe(202);
    const body = (await response.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ orderType, status, filledAt: null });
    expect(body.data).not.toHaveProperty("executionPrice");
    expect(body.data).not.toHaveProperty("position");
    expect(body.data).not.toHaveProperty("profit");
    expect(test.place).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "account-1", orderType, requestedVolume: "1.00000000" }),
    );
    await stop(test.server);
  });

  it("rejects unauthenticated, browser-originated, and cross-user commands before OrderService", async () => {
    const test = await harness();
    const command = {
      userId: USER_ID,
      accountId: "account-1",
      clientCommandId: "command-1",
      orderType: "MARKET",
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1",
    };
    const unauthenticated = await fetch(`${test.origin}/internal/v1/trading/orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command),
    });
    const browser = await post(test, "/internal/v1/trading/orders", command, {
      origin: "http://localhost:3000",
    });
    const foreign = await post(test, "/internal/v1/trading/orders", {
      ...command,
      accountId: "account-2",
    });

    expect(unauthenticated.status).toBe(401);
    expect(browser.status).toBe(403);
    expect(foreign.status).toBe(404);
    expect(test.place).not.toHaveBeenCalled();
    await stop(test.server);
  });

  it("routes cancellation through OrderService and never mutates an order itself", async () => {
    const test = await harness();
    const orderId = "40000000-0000-4000-8000-000000000002";
    const response = await post(test, "/internal/v1/trading/orders/cancel", {
      userId: USER_ID,
      accountId: "account-1",
      orderId,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { id: orderId, status: "CANCELLED" } });
    expect(test.cancel).toHaveBeenCalledWith({ accountId: "account-1", orderId });
    await stop(test.server);
  });

  it("returns an Engine-owned account/risk snapshot and fails closed for ineligible commands", async () => {
    const test = await harness();
    const snapshot = await post(test, "/internal/v1/trading/account-snapshot", {
      userId: USER_ID,
      accountId: "account-1",
    });
    expect(snapshot.status).toBe(200);
    expect(await snapshot.json()).toMatchObject({
      data: {
        publicAccountId: "PF-account-1",
        purpose: "CHALLENGE",
        riskAvailability: "AVAILABLE",
      },
    });

    test.place.mockRejectedValueOnce(
      new OrderCommandError("ACCOUNT_LOCKED", "Trading account is execution-locked"),
    );
    const rejected = await post(test, "/internal/v1/trading/orders", {
      userId: USER_ID,
      accountId: "account-1",
      clientCommandId: "locked-command",
      orderType: "MARKET",
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1",
    });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: { code: "ACCOUNT_LOCKED" } });
    await stop(test.server);
  });
});

describe("protection ingress", () => {
  it("authenticates and binds modification to account ownership", async () => {
    const test = await harness();
    const body = {
      userId: USER_ID,
      accountId: "account-1",
      positionId: "position-1",
      clientCommandId: "modify-1",
      stopLoss: null,
      takeProfit: "1.2",
    };
    const response = await post(test, "/internal/v1/trading/positions/protection", body);
    expect(response.status).toBe(200);
    expect(test.modify).toHaveBeenCalledWith(body);
    const foreign = await post(test, "/internal/v1/trading/positions/protection", {
      ...body,
      userId: OTHER_USER_ID,
    });
    expect(foreign.status).toBe(404);
    expect(test.modify).toHaveBeenCalledTimes(1);
    const extra = await post(test, "/internal/v1/trading/positions/protection", {
      ...body,
      secret: "ignored",
    });
    expect(extra.status).toBe(400);
  });
});
