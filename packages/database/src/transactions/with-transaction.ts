import type { Pool, QueryResult, QueryResultRow } from "pg";

const databaseTransactionBrand: unique symbol = Symbol("DatabaseTransaction");

export interface DatabaseTransaction {
  readonly [databaseTransactionBrand]: true;
  query<Row extends QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

const TRANSIENT_TRANSACTION_CODES = new Set(["40001", "40P01", "55P03", "57014"]);

export interface TransactionOptions {
  /** Total attempts, including the first. Retries are opt-in because callbacks must be replay-safe. */
  readonly maximumAttempts?: number;
  readonly initialRetryDelayMilliseconds?: number;
  readonly lockTimeoutMilliseconds?: number;
  readonly statementTimeoutMilliseconds?: number;
}

function positiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

function sqlState(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function withTransaction<Result>(
  pool: Pool,
  operation: (transaction: DatabaseTransaction) => Promise<Result>,
  options: TransactionOptions = {},
): Promise<Result> {
  const maximumAttempts = options.maximumAttempts ?? 1;
  const initialRetryDelayMilliseconds = options.initialRetryDelayMilliseconds ?? 10;
  positiveSafeInteger(maximumAttempts, "Maximum transaction attempts");
  positiveSafeInteger(initialRetryDelayMilliseconds, "Initial transaction retry delay");
  if (maximumAttempts > 5) throw new RangeError("Maximum transaction attempts cannot exceed 5");
  if (options.lockTimeoutMilliseconds !== undefined) {
    positiveSafeInteger(options.lockTimeoutMilliseconds, "Transaction lock timeout");
  }
  if (options.statementTimeoutMilliseconds !== undefined) {
    positiveSafeInteger(options.statementTimeoutMilliseconds, "Transaction statement timeout");
  }

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await transactionAttempt(pool, operation, options);
    } catch (error: unknown) {
      if (attempt >= maximumAttempts || !TRANSIENT_TRANSACTION_CODES.has(sqlState(error) ?? "")) {
        throw error;
      }
      await delay(initialRetryDelayMilliseconds * 2 ** (attempt - 1));
    }
  }
}

async function transactionAttempt<Result>(
  pool: Pool,
  operation: (transaction: DatabaseTransaction) => Promise<Result>,
  options: TransactionOptions,
): Promise<Result> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    if (options.lockTimeoutMilliseconds !== undefined) {
      await client.query("SELECT set_config('lock_timeout', $1, true)", [
        `${options.lockTimeoutMilliseconds}ms`,
      ]);
    }
    if (options.statementTimeoutMilliseconds !== undefined) {
      await client.query("SELECT set_config('statement_timeout', $1, true)", [
        `${options.statementTimeoutMilliseconds}ms`,
      ]);
    }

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
