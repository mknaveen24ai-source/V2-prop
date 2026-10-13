import type * as DatabaseModule from "@propfirm/database";
import { CANONICAL_LAUNCH_SYMBOLS } from "@propfirm/providers";
import { symbolSpecification } from "@propfirm/shared/trading";
import { assertExposureEntitlement, TradingEntitlementError } from "@propfirm/database";
import type { DatabaseClient } from "@propfirm/database";
import { describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { EngineTradingClient } from "../infrastructure/engine-trading.client.js";
import {
  TradingAccountNotActiveError,
  TradingAccountNotFoundError,
  TradingService,
} from "./trading.service.js";

vi.mock("@propfirm/database", async () => {
  const actual = await vi.importActual<typeof DatabaseModule>("@propfirm/database");
  return {
    ...actual,
    assertExposureEntitlement: vi.fn().mockResolvedValue(undefined),
    withTransaction: vi.fn(
      (pool: unknown, operation: (tx: DatabaseModule.DatabaseTransaction) => Promise<unknown>) => {
        void pool;
        return operation({
          query: vi.fn().mockResolvedValue({ rows: [] }),
        } as unknown as DatabaseModule.DatabaseTransaction);
      },
    ),
  };
});

function database(rows: readonly Record<string, unknown>[]): DatabaseClient {
  return {
    query: () =>
      Promise.resolve({ command: "SELECT", rowCount: rows.length, oid: 0, fields: [], rows }),
  } as unknown as DatabaseClient;
}

function harness(rows: readonly Record<string, unknown>[]) {
  const engine = {
    place: vi.fn().mockResolvedValue({ id: "order-1", status: "ACCEPTED" }),
    cancel: vi.fn().mockResolvedValue({ id: "order-1", status: "CANCELLED" }),
    snapshot: vi.fn().mockResolvedValue({ publicAccountId: "PF-1" }),
  };
  const clients = { database: database(rows) } as unknown as RuntimeClients;
  return {
    service: new TradingService(clients, engine as unknown as EngineTradingClient),
    engine,
  };
}

const OWNED_ACCOUNT = Object.freeze({
  id: "10000000-0000-4000-8000-000000000001",
  public_account_id: "PF-1",
  purpose: "CHALLENGE",
  status: "ACTIVE",
  currency: "USD",
  starting_balance: "100000.00000000",
  challenge_id: "20000000-0000-4000-8000-000000000001",
  challenge_type: "TWO_STEP",
  challenge_status: "ACTIVE",
  phase_number: 1,
  attempt_number: 1,
  funded_public_account_id: null,
  funded_mode: null,
  funded_status: null,
  funded_size: null,
});

describe("TradingService authority boundaries", () => {
  it("rejects unpaid exposure before forwarding to Engine", async () => {
    const test = harness([OWNED_ACCOUNT]);
    vi.mocked(assertExposureEntitlement).mockRejectedValueOnce(
      new TradingEntitlementError("BILLING_NOT_ENTITLED"),
    );
    await expect(
      test.service.place({
        userId: "user-1",
        publicAccountId: "PF-1",
        clientCommandId: "billing-denied",
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
      }),
    ).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
    expect(test.engine.place).not.toHaveBeenCalled();
  });
  it("publishes exactly the 30 canonical symbols without provider aliases", () => {
    const test = harness([]);
    const symbols = test.service.listSymbols();

    expect(symbols).toHaveLength(30);
    expect(symbols).toEqual(
      CANONICAL_LAUNCH_SYMBOLS.map((entry) => {
        const { digits, tickSize } = symbolSpecification(entry.canonicalSymbol);
        return {
          symbol: entry.canonicalSymbol,
          assetClass: entry.assetClass,
          enabled: entry.enabled,
          orderTypes: ["MARKET", "LIMIT", "STOP"],
          digits,
          tickSize,
        };
      }),
    );
    expect(symbols).toContainEqual(
      expect.objectContaining({ symbol: "NAS100", assetClass: "INDEX" }),
    );
    expect(symbols).not.toContainEqual(expect.objectContaining({ symbol: "USTEC" }));
    expect(symbols).not.toContainEqual(expect.objectContaining({ symbol: "DE30" }));
    expect(symbols).not.toContainEqual(expect.objectContaining({ symbol: "FR40" }));
    expect(JSON.stringify(symbols)).not.toContain("contractSize");
  });

  it("binds an order to the server-resolved internal account before Engine ingress", async () => {
    const test = harness([OWNED_ACCOUNT]);
    await test.service.place({
      userId: "user-1",
      publicAccountId: "PF-1",
      clientCommandId: "retry-key-1",
      orderType: "MARKET",
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1.00000000",
    });

    expect(test.engine.place).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: OWNED_ACCOUNT.id,
      clientCommandId: "retry-key-1",
      orderType: "MARKET",
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1.00000000",
    });
  });

  it("fails closed before Engine ingress when ownership resolution returns no account", async () => {
    const test = harness([]);

    await expect(
      test.service.place({
        userId: "user-1",
        publicAccountId: "FOREIGN",
        clientCommandId: "retry-key-1",
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
      }),
    ).rejects.toBeInstanceOf(TradingAccountNotFoundError);
    expect(test.engine.place).not.toHaveBeenCalled();
  });

  it.each(["LOCKED", "FAILED", "BREACH_PROCESSING", "CLOSED"])(
    "rejects new exposure for a %s account before Engine ingress",
    async (status) => {
      const test = harness([{ ...OWNED_ACCOUNT, status }]);

      await expect(
        test.service.place({
          userId: "user-1",
          publicAccountId: "PF-1",
          clientCommandId: `blocked-${status}`,
          orderType: "MARKET",
          side: "BUY",
          symbol: "EURUSD",
          requestedVolume: "1",
        }),
      ).rejects.toBeInstanceOf(TradingAccountNotActiveError);
      expect(test.engine.place).not.toHaveBeenCalled();
    },
  );

  it("continues to delegate risk-reducing commands to the Engine domain policy", async () => {
    const test = harness([{ ...OWNED_ACCOUNT, status: "LOCKED" }]);

    await expect(test.service.cancel("user-1", "PF-1", "order-1")).resolves.toMatchObject({
      status: "CANCELLED",
    });
    expect(test.engine.cancel).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: OWNED_ACCOUNT.id,
      orderId: "order-1",
    });
  });

  it("advertises supported cancellation and authoritative full or partial position close", async () => {
    const test = harness([OWNED_ACCOUNT]);

    await expect(test.service.listAccounts("user-1")).resolves.toMatchObject([
      {
        publicAccountId: "PF-1",
        capabilities: {
          orderTypes: ["MARKET", "LIMIT", "STOP"],
          cancelPendingOrder: true,
          closePosition: true,
          partialClose: true,
        },
      },
    ]);
  });
});
