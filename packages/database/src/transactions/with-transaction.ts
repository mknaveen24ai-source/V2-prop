import type { Pool, QueryResult, QueryResultRow } from "pg";

const databaseTransactionBrand: unique symbol = Symbol("DatabaseTransaction");

export interface DatabaseTransaction {
  readonly [databaseTransactionBrand]: true;
  query<Row extends QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

export async function withTransaction<Result>(
  pool: Pool,
  operation: (transaction: DatabaseTransaction) => Promise<Result>,
): Promise<Result> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const transaction: DatabaseTransaction = {
      [databaseTransactionBrand]: true,
      query<Row extends QueryResultRow>(
        text: string,
        parameters: readonly unknown[],
      ): Promise<QueryResult<Row>> {
        return client.query<Row>(text, [...parameters]);
      },
    };

    const result = await operation(transaction);
    await client.query("COMMIT");
    return result;
  } catch (error: unknown) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError: unknown) {
      throw new AggregateError(
        [error, rollbackError],
        "Database transaction failed and rollback also failed",
        { cause: rollbackError },
      );
    }

    throw error;
  } finally {
    client.release();
  }
}
