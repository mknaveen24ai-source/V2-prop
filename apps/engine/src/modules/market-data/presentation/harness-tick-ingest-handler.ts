import type { IncomingMessage, ServerResponse } from "node:http";
import type { MockMarketDataProvider } from "@propfirm/providers";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";

const DECIMAL = /^\d{1,12}(\.\d{1,10})?$/;
const SYMBOL = /^[A-Z0-9]{3,16}$/;
const MAXIMUM_TICKS = 2_000;
const MAXIMUM_BYTES = 262_144;

/**
 * Test-only ingress that replays tools/test-harness ticks into the mock provider. main.ts mounts it
 * only when config allows harness ingest (local/test with the mock provider). Timestamps are
 * stamped by the Engine clock, so a caller can drive prices but never forge freshness.
 */
export function createHarnessTickIngestHandler(
  provider: Pick<MockMarketDataProvider, "emitTick">,
  authSecret: string,
  now: () => Date,
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    if (request.method !== "POST" || request.url !== "/internal/v1/harness/ticks") {
      reply(404, { error: "NOT_FOUND" });
      request.resume();
      return;
    }
    if (
      request.headers.origin !== undefined ||
      !isInternalServiceAuthorized(request.headers.authorization, authSecret)
    ) {
      reply(401, { error: "INTERNAL_AUTHENTICATION_FAILED" });
      request.resume();
      return;
    }
    if (request.headers["content-type"] !== "application/json") {
      reply(415, { error: "CONTENT_TYPE_INVALID" });
      request.resume();
      return;
    }
    let bytes = 0;
    const chunks: Buffer[] = [];
    let finished = false;
    const timeout = setTimeout(() => {
      if (!finished) {
        finished = true;
        reply(408, { error: "REQUEST_TIMEOUT" });
        request.destroy();
      }
    }, 5_000);
    timeout.unref();
    request.on("close", () => clearTimeout(timeout));
    request.on("error", () => clearTimeout(timeout));
    request.on("data", (chunk: Buffer) => {
      if (finished) return;
      bytes += chunk.length;
      if (bytes > MAXIMUM_BYTES) {
        finished = true;
        clearTimeout(timeout);
        chunks.length = 0;
        reply(413, { error: "BODY_TOO_LARGE" });
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      clearTimeout(timeout);
      if (finished) return;
      finished = true;
      let ticks: { symbol: string; bid: string; ask: string }[];
      try {
        ticks = parseTicks(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown);
      } catch {
        reply(400, { error: "HARNESS_TICKS_INVALID" });
        return;
      }
      void (async () => {
        const receivedAt = now().toISOString();
        // Sequential, like a live feed: each tick runs the full accepted-tick pipeline.
        for (const tick of ticks)
          await provider.emitTick({
            ...tick,
            rawSymbol: tick.symbol,
            providerTimestamp: receivedAt,
            receivedTimestamp: receivedAt,
          });
        reply(200, { data: { emitted: ticks.length, receivedAt } });
      })().catch(() => reply(500, { error: "HARNESS_TICKS_FAILED" }));
    });
  };
}

function parseTicks(input: unknown): { symbol: string; bid: string; ask: string }[] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error();
  const body = input as Record<string, unknown>;
  const ticks = body["ticks"];
  if (
    Object.keys(body).some((key) => key !== "ticks") ||
    !Array.isArray(ticks) ||
    ticks.length === 0 ||
    ticks.length > MAXIMUM_TICKS
  )
    throw new Error();
  return ticks.map((value: unknown) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    const tick = value as Record<string, unknown>;
    const { symbol, bid, ask } = tick;
    if (
      Object.keys(tick).some((key) => key !== "symbol" && key !== "bid" && key !== "ask") ||
      typeof symbol !== "string" ||
      !SYMBOL.test(symbol) ||
      typeof bid !== "string" ||
      !DECIMAL.test(bid) ||
      typeof ask !== "string" ||
      !DECIMAL.test(ask)
    )
      throw new Error();
    return { symbol, bid, ask };
  });
}
