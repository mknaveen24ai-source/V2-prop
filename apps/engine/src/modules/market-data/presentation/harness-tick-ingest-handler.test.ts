import { once } from "node:events";
import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createHarnessTickIngestHandler } from "./harness-tick-ingest-handler.js";

const NOW = new Date("2026-10-23T09:00:00.000Z");

describe("Harness tick ingress", () => {
  it("authenticates before reading, validates strictly and stamps ticks with the Engine clock", async () => {
    const emitTick = vi.fn(() => Promise.resolve());
    const server = createServer(createHarnessTickIngestHandler({ emitTick }, "secret", () => NOW));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing address");
    const base = `http://127.0.0.1:${address.port}`;
    const send = (
      body: string,
      headers: Record<string, string> = {},
      path = "/internal/v1/harness/ticks",
    ) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer secret", ...headers },
        body,
      });
    const tick = { symbol: "EURUSD", bid: "1.08000", ask: "1.08010" };
    try {
      expect((await send("x".repeat(300_000), { authorization: "Bearer wrong" })).status).toBe(401);
      expect(
        (await send(JSON.stringify({ ticks: [tick] }), { origin: "https://browser.example" }))
          .status,
      ).toBe(401);
      expect(
        (await send(JSON.stringify({ ticks: [tick] }), {}, "/internal/v1/harness/x")).status,
      ).toBe(404);
      expect((await send("{}", { "content-type": "text/plain" })).status).toBe(415);
      for (const body of [
        { ticks: [] },
        { ticks: [{ ...tick, providerTimestamp: "2020-01-01T00:00:00.000Z" }] },
        { ticks: [{ ...tick, bid: 1.08 }] },
        { ticks: [{ ...tick, symbol: "eur/usd" }] },
        { ticks: [tick], extra: true },
        { ticks: Array.from({ length: 2_001 }, () => tick) },
      ])
        expect((await send(JSON.stringify(body))).status).toBe(400);
      expect((await send("x".repeat(262_145))).status).toBe(413);
      expect(emitTick).not.toHaveBeenCalled();

      const accepted = await send(JSON.stringify({ ticks: [tick, { ...tick, bid: "1.08001" }] }));
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({
        data: { emitted: 2, receivedAt: NOW.toISOString() },
      });
      expect(emitTick).toHaveBeenCalledTimes(2);
      expect(emitTick).toHaveBeenNthCalledWith(1, {
        ...tick,
        rawSymbol: "EURUSD",
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
      });
    } finally {
      server.close();
    }
  });
});
