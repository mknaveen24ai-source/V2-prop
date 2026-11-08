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
  on(event: "error", handler: (error: Error) => void): void;
  off(event: "error", handler: (error: Error) => void): void;
  release(error?: Error): void;
}

export interface EngineOwnershipGenerationOptions {
  /** Phase 9 owner-generation gate: resolves when the database is LIVE at the rolling generation
   * and rejects otherwise (`AUTHORITY_GENERATION_MISMATCH`, or an unreadable row). */
  readonly generationGate?: () => Promise<unknown>;
  /** How often the heartbeat re-checks the gate (default 15 s). */
  readonly generationCheckMilliseconds?: number;
  /** Consecutive non-mismatch gate failures tolerated before ownership is declared lost. */
  readonly unreadableGenerationLimit?: number;
}

export const ENGINE_GENERATION_CHECK_MILLISECONDS = 15_000;
export const ENGINE_UNREADABLE_GENERATION_LIMIT = 3;

const isGenerationMismatch = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "AUTHORITY_GENERATION_MISMATCH";

export class PostgresSingleEngineOwnership {
  #connection: AdvisoryConnection | null = null;
  readonly #lossHandlers = new Set<(error: unknown) => void>();
  #connectionErrorHandler: ((error: Error) => void) | undefined;
  #heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  #heartbeatInFlight = false;
  #lastGenerationCheck = 0;
  #unreadableGenerations = 0;
  readonly #generationCheckMilliseconds: number;
  readonly #unreadableGenerationLimit: number;

  constructor(
    private readonly database: DatabaseClient,
    private readonly heartbeatMilliseconds = 1_000,
    /** A heartbeat that has not answered by then counts as ownership loss: a half-open TCP
     * session (partition, host power loss) never errors, and PG only reaps the dead backend
     * (and its advisory lock) once the connection is actually closed. */
    private readonly heartbeatTimeoutMilliseconds = 5_000,
    private readonly generation: EngineOwnershipGenerationOptions = {},
  ) {
    this.#generationCheckMilliseconds =
      generation.generationCheckMilliseconds ?? ENGINE_GENERATION_CHECK_MILLISECONDS;
    this.#unreadableGenerationLimit =
      generation.unreadableGenerationLimit ?? ENGINE_UNREADABLE_GENERATION_LIMIT;
    if (
      !Number.isSafeInteger(this.#generationCheckMilliseconds) ||
      this.#generationCheckMilliseconds < 250
    )
      throw new RangeError("Engine ownership generation check must be at least 250 milliseconds");
    if (
      !Number.isSafeInteger(this.#unreadableGenerationLimit) ||
      this.#unreadableGenerationLimit < 1
    )
      throw new RangeError("Engine ownership unreadable generation limit must be at least 1");
    if (!Number.isSafeInteger(heartbeatMilliseconds) || heartbeatMilliseconds < 250) {
      throw new RangeError("Engine ownership heartbeat must be at least 250 milliseconds");
    }
    if (!Number.isSafeInteger(heartbeatTimeoutMilliseconds) || heartbeatTimeoutMilliseconds < 250) {
      throw new RangeError("Engine ownership heartbeat timeout must be at least 250 milliseconds");
    }
  }

  async acquire(): Promise<boolean> {
    if (this.#connection !== null) return true;
    // The gate runs before any lock is taken (and before a pool connection is checked out): a
    // process that is not the LIVE rolling owner never holds the Engine advisory lock. A throw
    // propagates to the runtime (acquire errors are fatal to the start).
    await this.generation.generationGate?.();
    this.#lastGenerationCheck = performance.now();
    this.#unreadableGenerations = 0;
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
      const errorHandler = (error: Error) => {
        if (this.#connection !== connection) return;
        this.#connection = null;
        this.#connectionErrorHandler = undefined;
        if (this.#heartbeatTimer !== undefined) clearInterval(this.#heartbeatTimer);
        this.#heartbeatTimer = undefined;
        for (const handler of this.#lossHandlers) handler(error);
        connection.release(error);
      };
      this.#connectionErrorHandler = errorHandler;
      connection.on("error", errorHandler);
      this.#heartbeatTimer = setInterval(
        () => void this.#heartbeat(connection),
        this.heartbeatMilliseconds,
      );
      this.#heartbeatTimer.unref?.();
      return true;
    } catch (error: unknown) {
      connection.release();
      throw error;
    }
  }

  onLoss(handler: (error: unknown) => void): () => void {
    this.#lossHandlers.add(handler);
    return () => this.#lossHandlers.delete(handler);
  }

  async release(): Promise<void> {
    const connection = this.#connection;
    if (connection === null) return;
    this.#connection = null;
    if (this.#heartbeatTimer !== undefined) clearInterval(this.#heartbeatTimer);
    this.#heartbeatTimer = undefined;
    const errorHandler = this.#connectionErrorHandler;
    this.#connectionErrorHandler = undefined;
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
      if (errorHandler !== undefined) connection.off("error", errorHandler);
      connection.release();
    }
  }

  /** The lock session's liveness probe, then (every 15 s) the owner-generation re-check. A
   * mismatch is an immediate loss; unreadable generations are tolerated a bounded number of times. */
  async #probe(connection: AdvisoryConnection): Promise<void> {
    await connection.query("SELECT 1", []);
    const gate = this.generation.generationGate;
    if (gate === undefined) return;
    if (performance.now() - this.#lastGenerationCheck < this.#generationCheckMilliseconds) return;
    try {
      await gate();
      this.#unreadableGenerations = 0;
    } catch (error: unknown) {
      if (isGenerationMismatch(error)) throw error;
      this.#unreadableGenerations += 1;
      if (this.#unreadableGenerations >= this.#unreadableGenerationLimit) throw error;
    }
    this.#lastGenerationCheck = performance.now();
  }

  async #heartbeat(connection: AdvisoryConnection): Promise<void> {
    if (this.#connection !== connection || this.#heartbeatInFlight) return;
    this.#heartbeatInFlight = true;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.#probe(connection),
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(
            () => reject(new Error("Engine ownership heartbeat timed out")),
            this.heartbeatTimeoutMilliseconds,
          );
        }),
      ]);
    } catch (error: unknown) {
      if (this.#connection !== connection) return;
      this.#connection = null;
      if (this.#heartbeatTimer !== undefined) clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = undefined;
      const handler = this.#connectionErrorHandler;
      this.#connectionErrorHandler = undefined;
      if (handler !== undefined) connection.off("error", handler);
      for (const lossHandler of this.#lossHandlers) lossHandler(error);
      connection.release(error instanceof Error ? error : new Error("Engine ownership was lost"));
    } finally {
      if (deadline !== undefined) clearTimeout(deadline);
      this.#heartbeatInFlight = false;
    }
  }
}
