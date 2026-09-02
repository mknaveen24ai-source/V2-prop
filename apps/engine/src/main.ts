import { createServer } from "node:http";
import { loadEngineConfig } from "@propfirm/config/server";
import { createDatabaseClient } from "@propfirm/database";
import {
  createEngineHealthHandler,
  EngineRuntime,
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "./modules/runtime/index.js";

const config = loadEngineConfig();
const database = createDatabaseClient({
  databaseUrl: config.database.url,
  pool: { max: 8 },
});
const runtime = new EngineRuntime(
  config.instanceId,
  new PostgresEngineHydrationRepository(database),
  new PostgresSingleEngineOwnership(database),
  // Day 30 owns provider connection, symbol subscription and fresh-quote readiness.
  { isReady: () => false },
);

const server = createServer(
  createEngineHealthHandler(runtime, {
    serviceName: config.serviceName,
    appVersion: config.appVersion,
  }),
);
let shutdownPromise: Promise<void> | undefined;

function closeServer(): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
}

function shutdown(): Promise<void> {
  shutdownPromise ??= (async () => {
    runtime.beginStopping();
    await closeServer();
    await runtime.stop();
    await database.close();
  })();
  return shutdownPromise;
}

function handleSignal(): void {
  void shutdown().catch(() => {
    process.exitCode = 1;
  });
}

process.once("SIGINT", handleSignal);
process.once("SIGTERM", handleSignal);

server.listen(config.port, () => {
  void runtime.start().catch(() => {
    process.exitCode = 1;
  });
});
