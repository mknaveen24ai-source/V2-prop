import type { DatabaseClient, QueryResultRow } from "@propfirm/database";

interface AdvisoryLockRow extends QueryResultRow {
  readonly acquired: boolean;
}

interface AdvisoryUnlockRow extends QueryResultRow {
  readonly released: boolean;
}

interface AdvisoryConnection {
  query<Row extends QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ readonly rows: Row[] }>;
  release(): void;
}

export class PostgresSingleEngineOwnership {
  #connection: AdvisoryConnection | null = null;

  constructor(private readonly database: DatabaseClient) {}

  async acquire(): Promise<boolean> {
    if (this.#connection !== null) return true;
    const connection = await this.database.pool.connect();
    try {
      const result = await connection.query<AdvisoryLockRow>(
        `SELECT pg_try_advisory_lock(
           hashtext(current_database()),
           hashtext('propfirm-v2-single-engine-owner')
         ) AS acquired`,
        [],
      );
      if (result.rows[0]?.acquired !== true) {
        connection.release();
        return false;
      }
      this.#connection = connection;
      return true;
    } catch (error: unknown) {
      connection.release();
      throw error;
    }
  }

  async release(): Promise<void> {
    const connection = this.#connection;
    if (connection === null) return;
    this.#connection = null;
    try {
      const result = await connection.query<AdvisoryUnlockRow>(
        `SELECT pg_advisory_unlock(
           hashtext(current_database()),
           hashtext('propfirm-v2-single-engine-owner')
         ) AS released`,
        [],
      );
      if (result.rows[0]?.released !== true) {
        throw new Error("Engine ownership advisory lock was not held by this connection");
      }
    } finally {
      connection.release();
    }
  }
}
