import { recordDatabaseTiming } from "../operations/operational-metrics.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema/index.js";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PoolConfig, QueryResult, QueryResultRow } from "pg";

export interface CreateDatabaseClientOptions {
  readonly databaseUrl: string;
  readonly pool?: Omit<PoolConfig, "connectionString">;
}

export interface DatabaseClient {
  readonly pool: Pool;
  readonly db: NodePgDatabase<typeof schema>;
  query<Row extends QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<QueryResult<Row>>;
  close(): Promise<void>;
}

export function createDatabaseClient(options: CreateDatabaseClientOptions): DatabaseClient {
  const pool = new Pool({
    ...options.pool,
    connectionString: options.databaseUrl,
  });
  const db = drizzle(pool, { schema });

  return Object.freeze({
    pool,
    db,
    query<Row extends QueryResultRow>(
      text: string,
      parameters: readonly unknown[],
    ): Promise<QueryResult<Row>> {
      const start = performance.now();
      return pool.query<Row>(text, [...parameters]).then(
        (result) => {
          recordDatabaseTiming(pool, "query", performance.now() - start, false);
          return result;
        },
        (error) => {
          recordDatabaseTiming(pool, "query", performance.now() - start, true);
          throw error;
        },
      );
    },
    close(): Promise<void> {
      return pool.end();
    },
  });
}
