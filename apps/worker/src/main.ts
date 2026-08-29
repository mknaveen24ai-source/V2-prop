import { loadWorkerConfig } from "@propfirm/config/server";

loadWorkerConfig();

const keepAlive = setInterval(() => undefined, 60_000);

function shutdown(): void {
  clearInterval(keepAlive);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
