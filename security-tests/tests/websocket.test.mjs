import { beforeAll, describe, expect, it } from "vitest";
import { closeInfo, connect, wait } from "../lib/ws.mjs";
import { loginTrader, state } from "../lib/stack.mjs";

const ticketFor = async (trader) =>
  (await trader.client.post("/api/v1/realtime/ticket", {}, { headers: {} })).json?.data?.ticket;
const authOk = (session) => session.frames.some((f) => f.type === "AUTH_OK");
const hasType = (session, type) => session.frames.some((f) => f.type === type);

let trader;
beforeAll(async () => {
  trader = await loginTrader();
});

describe("[WebSocket] upgrade gating", () => {
  it("rejects a foreign Origin at the upgrade", async () => {
    const session = connect({ origin: "http://evil.example" });
    await expect(session.open).rejects.toBeDefined();
  });

  it("rejects a non-/realtime path at the upgrade", async () => {
    const session = connect({ path: "/realtime/not-here" });
    await expect(session.open).rejects.toBeDefined();
  });
});

describe("[WebSocket] authentication", () => {
  it("accepts a valid single-use ticket and scopes accounts server-side", async () => {
    const session = connect();
    await session.open;
    session.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: await ticketFor(trader) }));
    await wait(500);
    expect(authOk(session)).toBe(true);
    // A trader with no funded/challenge-owned Engine accounts is scoped to an empty set, not everyone's.
    expect(session.frames.find((f) => f.type === "AUTH_OK").accounts).toEqual([]);
    session.socket.close();
  });

  it("closes a connection that never authenticates (auth timeout)", async () => {
    const session = connect();
    await session.open;
    const info = await closeInfo(session, 8000);
    expect(info).not.toBeNull();
    expect(info.code).toBe(4401);
  });

  it("closes when the first frame is not AUTH", async () => {
    const session = connect();
    await session.open;
    session.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    const info = await closeInfo(session, 3000);
    expect(info).not.toBeNull();
    expect(info.code).toBe(4401);
  });

  it("rejects a reused ticket on a second connection", async () => {
    const ticket = await ticketFor(trader);
    const first = connect();
    await first.open;
    first.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: ticket }));
    await wait(500);
    expect(authOk(first)).toBe(true);
    const second = connect();
    await second.open;
    second.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: ticket }));
    const info = await closeInfo(second, 3000);
    expect(info).not.toBeNull();
    expect(authOk(second)).toBe(false);
    first.socket.close();
  });

  it("rejects an expired ticket (TTL is 5 s in this stack)", async () => {
    const ticket = await ticketFor(trader);
    await wait(6000);
    const session = connect();
    await session.open;
    session.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: ticket }));
    const info = await closeInfo(session, 3000);
    expect(info).not.toBeNull();
    expect(authOk(session)).toBe(false);
  });

  it("rejects a forged / unknown ticket", async () => {
    const session = connect();
    await session.open;
    session.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "a".repeat(43) }));
    const info = await closeInfo(session, 3000);
    expect(info).not.toBeNull();
    expect(authOk(session)).toBe(false);
  });
});

describe("[WebSocket] frame limits", () => {
  it("rejects an oversized frame without authenticating", async () => {
    const session = connect();
    await session.open;
    session.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "x".repeat(2 * 1024 * 1024) }));
    const info = await closeInfo(session, 3000);
    expect(info).not.toBeNull();
    expect(authOk(session)).toBe(false);
  });

  it("rejects a binary frame", async () => {
    const session = connect();
    await session.open;
    session.socket.send(Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const info = await closeInfo(session, 3000);
    expect(info).not.toBeNull();
    expect(authOk(session)).toBe(false);
  });

  it("survives a flood of pre-auth frames by closing the connection, not the server", async () => {
    const session = connect();
    await session.open;
    for (let i = 0; i < 500; i++)
      session.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    const info = await closeInfo(session, 3000);
    expect(info).not.toBeNull();
    // The Engine is still up for a fresh, correct handshake.
    const healthy = connect();
    await healthy.open;
    healthy.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: await ticketFor(trader) }));
    await wait(500);
    expect(authOk(healthy)).toBe(true);
    healthy.socket.close();
  });
});

// R-08: the Engine re-validates every live session against the API (first after 7.5 s, then every
// 7.5 s with a 15 s lease). It once posted extra keys to a strict route, so every healthy socket
// was closed with 4401 at ~7.5 s. These tests hold sockets across real re-validation cycles.
describe("[WebSocket] session re-validation (R-08)", () => {
  it("keeps an authenticated socket open past two session re-validation cycles", async () => {
    const holder = await loginTrader();
    const session = connect();
    await session.open;
    session.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: await ticketFor(holder) }));
    await wait(500);
    expect(authOk(session)).toBe(true);
    // 18 s covers validations at ~7.5 s and ~15 s; any close inside the window fails the test.
    const info = await closeInfo(session, 18_000);
    expect(info).toBeNull();
    expect(session.socket.readyState).toBe(1);
    // Initial snapshot plus one reconciliation snapshot per successful validation.
    expect(session.frames.filter((f) => f.type === "SNAPSHOT").length).toBeGreaterThanOrEqual(3);
    expect(hasType(session, "ERROR")).toBe(false);
    session.socket.close();
  });

  it("closes a live socket with 4401 after the trader logs out", async () => {
    // A fresh trader: logging out must not invalidate the shared `trader` used by other tests.
    const leaving = await loginTrader();
    const session = connect();
    await session.open;
    session.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: await ticketFor(leaving) }));
    await wait(500);
    expect(authOk(session)).toBe(true);
    const loggedOut = await leaving.client.post("/api/v1/auth/logout", {});
    expect([200, 201]).toContain(loggedOut.status);
    // Revocation push closes at once; the 7.5 s fallback validation bounds a lost notification.
    const info = await closeInfo(session, 12_000);
    expect(info).not.toBeNull();
    expect(info.code).toBe(4401);
  });
});
