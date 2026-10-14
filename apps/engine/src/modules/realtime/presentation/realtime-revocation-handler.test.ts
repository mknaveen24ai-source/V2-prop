import { once } from "node:events";
import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createRealtimeRevocationHandler } from "./realtime-revocation-handler.js";

const USER = "20000000-0000-4000-8000-000000000001";
const SESSION = "20000000-0000-4000-8000-000000000002";

describe("Realtime revocation ingress", () => {
  it("authenticates before reading and invokes only strictly scoped revocations", async () => {
    const revoke = vi.fn();
    const server = createServer(createRealtimeRevocationHandler({ revoke }, "secret"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing address");
    const url = `http://127.0.0.1:${address.port}/internal/v1/realtime/revoke`;
    const send = (body: string, headers: Record<string, string> = {}) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer secret", ...headers },
        body,
      });
    try {
      expect((await send("x".repeat(10000), { authorization: "Bearer wrong" })).status).toBe(401);
      expect(
        (await send(JSON.stringify({ userId: USER }), { origin: "https://browser.example" }))
          .status,
      ).toBe(401);
      expect((await send(JSON.stringify({ userId: USER, all: true }))).status).toBe(400);
      expect((await send(JSON.stringify({ userId: "wrong" }))).status).toBe(400);
      expect((await send("x".repeat(1025))).status).toBe(413);
      expect(revoke).not.toHaveBeenCalled();
      const targeted = await send(JSON.stringify({ userId: USER, sessionId: SESSION }));
      expect(targeted.status).toBe(200);
      expect(await targeted.json()).toEqual({ data: { revoked: true } });
      expect(revoke).toHaveBeenLastCalledWith(USER, SESSION);
      expect((await send(JSON.stringify({ userId: USER }))).status).toBe(200);
      expect(revoke).toHaveBeenLastCalledWith(USER, undefined);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
