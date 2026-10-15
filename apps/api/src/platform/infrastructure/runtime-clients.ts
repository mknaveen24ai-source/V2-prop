import { Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { createDatabaseClient, type DatabaseClient } from "@propfirm/database";
import { createClient, type RedisClientType } from "redis";

@Injectable()
export class RuntimeClients implements OnApplicationShutdown {
  readonly database: DatabaseClient;
  readonly redis: RedisClientType;

  constructor() {
    const config = loadApiConfig();
    this.database = createDatabaseClient({
      databaseUrl: config.database.url,
      pool: { max: config.database.poolMax },
    });
    this.redis = createClient({ url: config.redis.url });
  }

  async connect(): Promise<void> {
    if (!this.redis.isOpen) await this.redis.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([
      this.database.close(),
      this.redis.isOpen ? this.redis.quit().then(() => undefined) : Promise.resolve(),
    ]);
  }
}
