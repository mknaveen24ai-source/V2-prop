import type { IncomingMessage, ServerResponse } from "node:http";
import type { EngineRuntime, EngineRuntimeStatus } from "../application/index.js";

export interface EngineHealthMetadata {
  readonly serviceName: "engine";
  readonly appVersion: string;
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.writeHead(statusCode, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function boundedReadiness(
  runtime: EngineRuntime,
  timeoutMilliseconds: number,
): Promise<EngineRuntimeStatus> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      runtime.refreshReadiness(),
      new Promise<EngineRuntimeStatus>((resolve) => {
        timeout = setTimeout(() => resolve(runtime.status()), timeoutMilliseconds);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

export function createEngineHealthHandler(
  runtime: EngineRuntime,
  metadata: EngineHealthMetadata,
  readinessTimeoutMilliseconds = 1_000,
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response): void => {
    if (request.method !== "GET") {
      response.writeHead(405, { allow: "GET" }).end();
      return;
    }
    if (request.url === "/live") {
      sendJson(response, 200, { service: metadata.serviceName, status: "alive" });
      return;
    }
    if (request.url === "/version") {
      sendJson(response, 200, {
        service: metadata.serviceName,
        version: metadata.appVersion,
      });
      return;
    }
    if (request.url === "/ready") {
      void boundedReadiness(runtime, readinessTimeoutMilliseconds)
        .then((status) => {
          sendJson(response, status.ready ? 200 : 503, {
            service: metadata.serviceName,
            status: status.ready ? "ready" : "not-ready",
            phase: status.phase,
          });
        })
        .catch(() => {
          sendJson(response, 503, {
            service: metadata.serviceName,
            status: "not-ready",
            phase: runtime.status().phase,
          });
        });
      return;
    }
    response.writeHead(404).end();
  };
}
