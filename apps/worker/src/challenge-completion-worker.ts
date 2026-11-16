import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import type { ChallengeCompletionApiClient } from "./challenge-completion-api.client.js";
import { InFlightTracker } from "./in-flight.js";

interface SettlementTrigger extends QueryResultRow {
  readonly id: string;
  /** The attempt to evaluate: the payload's attempt, or (reconciled duty) the qualification's. */
  readonly attempt_id: string | null;
  readonly attempt_count: number;
}

/** Delivers durable completion triggers; qualification and lifecycle mutations belong to the API. */
export class ChallengeCompletionWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #stopping = false;
  readonly #inFlight = new InFlightTracker();
  readonly #instanceId = randomUUID();

  constructor(
    private readonly database: DatabaseClient,
    private readonly completion: ChallengeCompletionApiClient,
    private readonly intervalMilliseconds = 1_000,
    /**
     * PF-06: triggers handled at once. Each one holds no database connection while the API call
     * runs, and the API serializes work per account, so a small fixed bound is safe.
     */
    private readonly concurrency = 4,
  ) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new RangeError("Challenge completion concurrency must be a positive safe integer");
    }
  }

  /** R-09: set by `startLoop`; called after each completed run. */
  onTick: () => void = () => undefined;

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopping = false;
    const run = () => {
      void this.runOnce(new Date()).catch(() =>
        console.error("CHALLENGE_COMPLETION_WORKER_FAILED"),
      );
    };
    this.#timer = setInterval(run, this.intervalMilliseconds);
    run();
  }

  /** R-03: stops scheduling, claims no further trigger, and resolves once the running one is done. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#inFlight.drain();
  }

  runOnce(now: Date, limit = 25): Promise<number> {
    return this.#inFlight.track(this.#runOnce(now, limit));
  }

  async #runOnce(now: Date, limit: number): Promise<number> {
    if (this.#running) return 0;
    this.#running = true;
    try {
      // PF-06: up to `concurrency` lanes drain the outbox at once. A trigger is reserved before
      // its claim so that no more than `limit` are claimed in total, and a lane that finds the
      // outbox empty, or that meets a database failure, ends the run for every lane.
      let reserved = 0;
      let handled = 0;
      let finished = false;
      const lane = async (): Promise<void> => {
        try {
          while (!finished && reserved < limit && !this.#stopping) {
            reserved += 1;
            const row = await this.claim(now);
            if (row === undefined) {
              reserved -= 1;
              finished = true;
              return;
            }
            handled += 1;
            await this.deliver(row, now);
          }
        } catch (error) {
          finished = true;
          throw error;
        }
      };
      const lanes = Array.from({ length: Math.min(this.concurrency, Math.max(1, limit)) }, () =>
        lane(),
      );
      const settled = await Promise.allSettled(lanes);
      for (const outcome of settled) {
        if (outcome.status === "rejected") throw outcome.reason;
      }
      this.onTick();
      return handled;
    } finally {
      this.#running = false;
    }
  }

  private async deliver(row: SettlementTrigger, now: Date): Promise<void> {
    try {
      if (typeof row.attempt_id !== "string") {
        throw new Error("CHALLENGE_COMPLETION_PAYLOAD_INVALID");
      }
      const result = await this.completion.evaluate(row.attempt_id);
      // Breach-vs-qualification ties do not exist (D-04: breach wins, decided by the API).
      // Only the historical finite-deadline tie stays unresolved and is retried.
      if (result === "UNRESOLVED_DEADLINE_TIE") {
        throw new Error("CHALLENGE_COMPLETION_BOUNDARY_UNRESOLVED");
      }
      await this.database.query(
        `UPDATE outbox_messages SET published_at=$3,last_error_code=NULL,locked_by=NULL,locked_at=NULL
          WHERE id=$1 AND locked_by=$2 AND published_at IS NULL`,
        [row.id, this.#instanceId, now],
      );
    } catch {
      // Outbox retry plus stale-lease recovery covers crashes and lost HTTP responses.
      const delaySeconds = Math.min(3_600, 5 * 2 ** Math.min(row.attempt_count, 10));
      await this.database.query(
        `UPDATE outbox_messages SET available_at=$3,last_error_code='CHALLENGE_COMPLETION_RETRY',
            locked_by=NULL,locked_at=NULL
          WHERE id=$1 AND locked_by=$2 AND published_at IS NULL`,
        [row.id, this.#instanceId, new Date(now.getTime() + delaySeconds * 1_000)],
      );
    }
  }

  private claim(now: Date): Promise<SettlementTrigger | undefined> {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<SettlementTrigger>(
        // PV-ROLLING-MODEL-002 Phase 6 (design 5.3): one owner for every completion trigger. The
        // two settlement events and the Engine equity witness carry the attempt id; a reconciled
        // EVALUATION_QUALIFICATION duty names its qualification (generationKey), which names the
        // attempt. Other liquidation causes are not claimed here.
        `SELECT id,attempt_count,
                CASE WHEN event_type='AccountLiquidationReconciled'
                     THEN (SELECT q.challenge_phase_attempt_id::text FROM evaluation_qualifications q
                            WHERE q.id::text = payload->>'generationKey')
                     ELSE payload->>'attemptId' END AS attempt_id
           FROM outbox_messages
          WHERE (event_type IN ('ChallengeSettlementEvaluated','ChallengeOrderTerminalized',
                                'ChallengeEquityTargetWitnessed')
                 OR (event_type='AccountLiquidationReconciled'
                     AND payload->>'cause'='EVALUATION_QUALIFICATION'))
            AND published_at IS NULL
            AND available_at <= $1
            AND (locked_at IS NULL OR locked_at < $1::timestamptz - interval '2 minutes')
          ORDER BY available_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [now],
      );
      const row = selected.rows[0];
      if (row === undefined) return undefined;
      await transaction.query(
        `UPDATE outbox_messages SET locked_by=$2,locked_at=$3,attempt_count=attempt_count+1 WHERE id=$1`,
        [row.id, this.#instanceId, now],
      );
      return row;
    });
  }
}
