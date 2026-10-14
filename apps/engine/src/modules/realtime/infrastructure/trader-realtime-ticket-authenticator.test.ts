import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import { EngineHotState } from "../../runtime/domain/index.js";
import { TraderRealtimeTicketAuthenticator } from "./trader-realtime-ticket-authenticator.js";

const IDENTITY = {
  sessionId: "session-1",
  tokenVersion: "1",
  sessionExpiresAt: new Date(Date.now() + 60000).toISOString(),
};
const USER_ID = "20000000-0000-4000-8000-000000000001";

function harness() {
  let ready = true;
  let realtimeReady = true;
  const owner = { ...createHydratedAccountFixture("account-1"), userId: USER_ID };
  const other = {
    ...createHydratedAccountFixture("account-2"),
    userId: "30000000-0000-4000-8000-000000000001",
  };
  const hotState = new EngineHotState({ accounts: [owner, other], hydratedAt: new Date() });
  const consumed = new Set<string>();
  let consumeCount = 0;
  const authenticator = new TraderRealtimeTicketAuthenticator(
    {
      validate: (identity) =>
        Promise.resolve({ ...identity, sessionExpiresAt: IDENTITY.sessionExpiresAt }),
      consume(ticket) {
        consumeCount += 1;
        if (ticket !== "valid-ticket" || consumed.has(ticket)) {
          return Promise.reject(new Error("ticket rejected"));
        }
        consumed.add(ticket);
        return Promise.resolve({ ...IDENTITY, userId: USER_ID });
      },
    },
    { status: () => ({ ready, realtimeReady }), hotState },
  );
  return {
    authenticator,
    consumeCount: () => consumeCount,
    setReady: (value: boolean) => {
      ready = value;
    },
    setRealtimeReady: (value: boolean) => {
      realtimeReady = value;
    },
  };
}

describe("TraderRealtimeTicketAuthenticator", () => {
  it("consumes a valid ticket and derives only the trader's Engine-owned accounts", async () => {
    const test = harness();

    await expect(test.authenticator.authenticate("valid-ticket")).resolves.toEqual({
      ...IDENTITY,
      userId: USER_ID,
      accountIds: ["account-1"],
    });
  });

  it("rejects ticket replay", async () => {
    const test = harness();

    await expect(test.authenticator.authenticate("valid-ticket")).resolves.toBeDefined();
    await expect(test.authenticator.authenticate("valid-ticket")).rejects.toMatchObject({
      code: "TRADER_REALTIME_AUTH_FAILED",
    });
  });

  it("fails closed without consuming a ticket while authoritative Engine state is unavailable", async () => {
    const test = harness();
    test.setRealtimeReady(false);

    await expect(test.authenticator.authenticate("valid-ticket")).rejects.toMatchObject({
      code: "TRADER_REALTIME_AUTH_FAILED",
    });
    expect(test.consumeCount()).toBe(0);
  });

  it("rejects invalid or expired tickets returned by the API verifier", async () => {
    const test = harness();

    await expect(test.authenticator.authenticate("expired-ticket")).rejects.toMatchObject({
      code: "TRADER_REALTIME_AUTH_FAILED",
    });
  });

  it("authenticates market subscriptions while unrelated required market data blocks execution", async () => {
    const test = harness();
    test.setReady(false);
    await expect(test.authenticator.authenticate("valid-ticket")).resolves.toEqual({
      ...IDENTITY,
      userId: USER_ID,
      accountIds: ["account-1"],
    });
  });

  it("permits a valid trader with no owned accounts", async () => {
    const authenticator = new TraderRealtimeTicketAuthenticator(
      {
        consume: () => Promise.resolve({ ...IDENTITY, userId: USER_ID }),
        validate: (identity) =>
          Promise.resolve({ ...identity, sessionExpiresAt: IDENTITY.sessionExpiresAt }),
      },
      {
        status: () => ({ ready: false, realtimeReady: true }),
        hotState: new EngineHotState({ accounts: [], hydratedAt: new Date() }),
      },
    );
    await expect(authenticator.authenticate("valid-ticket")).resolves.toEqual({
      ...IDENTITY,
      userId: USER_ID,
      accountIds: [],
    });
  });

  it("rechecks realtime readiness after asynchronous ticket consumption", async () => {
    let realtimeReady = true;
    const authenticator = new TraderRealtimeTicketAuthenticator(
      {
        validate: (identity) =>
          Promise.resolve({ ...identity, sessionExpiresAt: IDENTITY.sessionExpiresAt }),
        consume: () => {
          realtimeReady = false;
          return Promise.resolve({ ...IDENTITY, userId: USER_ID });
        },
      },
      {
        status: () => ({ ready: true, realtimeReady }),
        hotState: new EngineHotState({ accounts: [], hydratedAt: new Date() }),
      },
    );
    await expect(authenticator.authenticate("valid-ticket")).rejects.toMatchObject({
      code: "TRADER_REALTIME_AUTH_FAILED",
    });
  });
});
