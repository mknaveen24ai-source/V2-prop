import { createServer, type Server } from "node:http";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  flushErrorReports,
  initErrorReporting,
  reportError,
  resetErrorReportingForTests,
} from "./error-reporter.js";

interface CaptureServer {
  readonly dsn: string;
  readonly envelopes: Record<string, unknown>[];
  readonly requests: () => number;
  close(): Promise<void>;
}

/** A local stand-in for Sentry's ingest endpoint: collects every event envelope it receives. */
async function captureServer(): Promise<CaptureServer> {
  const envelopes: Record<string, unknown>[] = [];
  let requests = 0;
  const server: Server = createServer((request, response) => {
    requests += 1;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let body = Buffer.concat(chunks);
      if (request.headers["content-encoding"] === "gzip") body = gunzipSync(body);
      const lines = body.toString("utf8").split("\n").filter(Boolean);
      for (let index = 1; index + 1 < lines.length; index += 2) {
        const itemHeader = JSON.parse(lines[index]!) as { type?: string };
        if (itemHeader.type === "event")
          envelopes.push(JSON.parse(lines[index + 1]!) as Record<string, unknown>);
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    dsn: `http://0123456789abcdef@127.0.0.1:${port}/1`,
    envelopes,
    requests: () => requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

afterEach(() => resetErrorReportingForTests());

describe("error reporting (O-01)", () => {
  it("is completely off without a DSN: the SDK is not even loaded", async () => {
    const loadSdk = vi.fn();
    const handle = await initErrorReporting(
      { dsn: undefined, release: "r", environment: "production", service: "api" },
      loadSdk,
    );
    expect(handle).toEqual({ enabled: false });
    expect(loadSdk).not.toHaveBeenCalled();
    expect(() => reportError(new Error("ignored"))).not.toThrow();
    await expect(flushErrorReports(50)).resolves.toBe(true);
  });

  it("sends a scrubbed, tagged event to the DSN and nothing else", async () => {
    const capture = await captureServer();
    try {
      const handle = await initErrorReporting({
        dsn: capture.dsn,
        release: "prop-venturas-api:sha-abc1234",
        environment: "staging",
        service: "api",
      });
      expect(handle.enabled).toBe(true);
      const failure = new Error(
        "payout failed for jane@example.com to 0x52908400098527886E0F7030069857D2E4169EE7 with Bearer 3f9a1c7e5b2d4a608f1e9c3b7d5a2f40",
      );
      reportError(failure, { route: "/api/v1/payouts/:id" });
      await flushErrorReports(3_000);
      const event = capture.envelopes[0];
      expect(event).toBeDefined();
      const text = JSON.stringify(event);
      expect(text).not.toContain("jane@example.com");
      expect(text).not.toContain("0x52908400098527886E0F7030069857D2E4169EE7");
      expect(text).not.toContain("3f9a1c7e5b2d4a608f1e9c3b7d5a2f40");
      expect(event).toMatchObject({
        release: "prop-venturas-api:sha-abc1234",
        environment: "staging",
        tags: { service: "api", route: "/api/v1/payouts/:id" },
      });
      expect(event).not.toHaveProperty("user");
    } finally {
      await capture.close();
    }
  }, 20_000);
});
