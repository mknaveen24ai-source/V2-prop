import type { OnApplicationShutdown } from "@nestjs/common";
import { createDatabaseClient, type DatabaseClient, type QueryResultRow } from "@propfirm/database";

const QUERY_TIMEOUT_GRACE_MILLISECONDS = 250;

export class AdminSystemHealthDatabaseProbe implements OnApplicationShutdown {
  private readonly database: DatabaseClient;

  constructor(databaseUrl: string, timeoutMilliseconds: number) {
    if (!Number.isSafeInteger(timeoutMilliseconds) || timeoutMilliseconds <= 0) {
      throw new Error("System health database timeout must be a positive safe integer");
    }

    this.database = createDatabaseClient({
      databaseUrl,
      pool: {
        application_name: "prop-venturas-api-admin-system-health",
        // Acquisition is bounded; PostgreSQL cancels active work first, and the
        // driver timeout tears down an unresponsive connection after a short grace.
        connectionTimeoutMillis: timeoutMilliseconds,
        max: 1,
        query_timeout: timeoutMilliseconds + QUERY_TIMEOUT_GRACE_MILLISECONDS,
        statement_timeout: timeoutMilliseconds,
      },
    });
  }

  query<Row extends QueryResultRow>(text: string, parameters: readonly unknown[]) {
    return this.database.query<Row>(text, parameters);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.database.close();
  }
}
