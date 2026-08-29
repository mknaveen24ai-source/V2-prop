/**
 * @propfirm/database - Transaction Manager Interface
 * Supports ACID transactions with isolated PostgreSQL connections.
 */

export interface ITransactionContext {
  readonly transactionId: string;
}

export interface ITransactionManager {
  runInTransaction<T>(
    work: (ctx: ITransactionContext) => Promise<T>,
  ): Promise<T>;
}
