import type { IncomingMessage, ServerResponse } from "node:http";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import type { TraderRealtimeServer } from "./trader-realtime-server.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createRealtimeRevocationHandler(
  realtime: Pick<TraderRealtimeServer, "revoke">,
  authSecret: string,
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    if (request.method !== "POST" || request.url !== "/internal/v1/realtime/revoke") {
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
      if (bytes > 1_024) {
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
      try {
        const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        if (typeof input !== "object" || input === null || Array.isArray(input))
          throw new Error("INVALID");
        const row = input as Record<string, unknown>;
        if (
          Object.keys(row).some((key) => key !== "userId" && key !== "sessionId") ||
          typeof row["userId"] !== "string" ||
          !UUID.test(row["userId"]) ||
          (row["sessionId"] !== undefined &&
            (typeof row["sessionId"] !== "string" || !UUID.test(row["sessionId"])))
        )
          throw new Error("INVALID");
        realtime.revoke(row["userId"], row["sessionId"]);
        reply(200, { data: { revoked: true } });
      } catch {
        reply(400, { error: "REVOCATION_INVALID" });
      }
    });
  };
}
