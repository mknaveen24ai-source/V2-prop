import { Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { createDatabaseClient, type DatabaseClient } from "@propfirm/database";
import { createClient, type RedisClientType } from "redis";

/** R-04: readiness probes must never queue behind request traffic, so they own a tiny pool.
 * It opens at most two short-lived connections per API process and fails fast. */
const READINESS_POOL = Object.freeze({
  max: 2,
  connectionTimeoutMillis: 1_000,
  idleTimeoutMillis: 10_000,
  statement_timeout: 1_500,
  query_timeout: 1_500,
  application_name: "prop-venturas-api-readiness",
});

@Injectable()
export class RuntimeClients implements OnApplicationShutdown {
  readonly database: DatabaseClient;
  /** Dedicated pool used only by `HealthService.ready()`. */
  readonly readinessDatabase: DatabaseClient;
  readonly redis: RedisClientType;

  constructor() {
    const config = loadApiConfig();
    this.database = createDatabaseClient({
      databaseUrl: config.database.url,
      pool: { max: config.database.poolMax, application_name: "prop-venturas-api" },
    });
    this.readinessDatabase = createDatabaseClient({
      databaseUrl: config.database.url,
      pool: { ...READINESS_POOL },
    });
    this.redis = createClient({ url: config.redis.url });
  }

  async connect(): Promise<void> {
    if (!this.redis.isOpen) await this.redis.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([
      this.database.close(),
      this.readinessDatabase.close(),
      this.redis.isOpen ? this.redis.quit().then(() => undefined) : Promise.resolve(),
    ]);
  }
}
