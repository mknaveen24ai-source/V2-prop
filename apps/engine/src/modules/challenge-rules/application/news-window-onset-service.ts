import type { Clock } from "@propfirm/shared/time";
import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import type { EngineRuntime } from "../../runtime/application/index.js";
import { PositionCloseError, type PositionCloseService } from "../../orders/application/index.js";
import type { DrizzleNewsWindowGuard } from "../infrastructure/drizzle-news-window-guard.js";

interface ActiveWindowRow extends QueryResultRow {
  readonly active: boolean;
}

export interface NewsWindowOnsetResult {
  readonly inspectedPositions: number;
  readonly restrictedAccounts: number;
  readonly breachedAccounts: number;
  readonly closedPositions: number;
}

/**
 * Polls only while a HIGH-impact window is active. Durable account+event idempotency makes
 * repeated polls and restart recovery safe without a per-tick database path.
 */
export class NewsWindowOnsetService {
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<NewsWindowOnsetResult> | undefined;

  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: EngineRuntime,
    private readonly guard: Pick<DrizzleNewsWindowGuard, "observe">,
    private readonly positions: Pick<PositionCloseService, "close">,
    private readonly clock: Clock,
    private readonly intervalMilliseconds = 1_000,
  ) {
    if (!Number.isSafeInteger(intervalMilliseconds) || intervalMilliseconds < 1_000) {
      throw new RangeError("News onset interval must be at least one second");
    }
  }

  start(): void {
    if (this.#timer !== undefined) return;
    const run = () => void this.poll().catch(() => this.runtime.beginStopping());
    run();
    this.#timer = setInterval(run, this.intervalMilliseconds);
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  poll(now = this.clock.now()): Promise<NewsWindowOnsetResult> {
    if (this.#polling !== undefined) return this.#polling;
    const operation = this.#poll(now);
    this.#polling = operation;
    const clear = () => {
      if (this.#polling === operation) this.#polling = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  async #poll(now: Date): Promise<NewsWindowOnsetResult> {
    if (!this.runtime.status().ready) return this.#result(0, 0, 0, 0);
    const window = await this.database.query<ActiveWindowRow>(
      `SELECT EXISTS (
         SELECT 1 FROM economic_events
          WHERE provider='FOREX_FACTORY' AND impact='HIGH' AND status <> 'CANCELLED'
            AND scheduled_at - interval '3 minutes' <= $1
            AND scheduled_at + interval '3 minutes' >= $1
       ) AS active`,
      [now],
    );
    if (window.rows[0]?.active !== true) return this.#result(0, 0, 0, 0);
    const hotState = this.runtime.hotState;
    if (hotState === null) return this.#result(0, 0, 0, 0);

    const positions = hotState.accountIds.flatMap((accountId) => {
      const account = hotState.getAccount(accountId);
      if (account === undefined || account.status !== "ACTIVE") return [];
      return account.positions.filter((position) => position.status === "OPEN");
    });
    const restricted = new Set<string>();
    const breached = new Set<string>();
    let closedPositions = 0;
    for (const position of positions) {
      const recorded = await this.guard.observe({
        accountId: position.tradingAccountId,
        symbol: position.symbol,
        actionType: "NEWS_WINDOW_ONSET",
        logicalActionId: `news-window-onset:${position.id}`,
        occurredAt: now,
      });
      if (recorded === null) continue;
      restricted.add(position.tradingAccountId);
      if (recorded.disposition === "BREACH") {
        breached.add(position.tradingAccountId);
        hotState.updateAccountStatus(position.tradingAccountId, "BREACH_PROCESSING");
      }
      try {
        await this.positions.close({
          accountId: position.tradingAccountId,
          positionId: position.id,
          clientCommandId: `news-window:${recorded.eventKey}:${position.id}`,
          volume: position.openVolume,
          reason: "NEWS_WINDOW",
          occurredAt: now,
        });
        closedPositions += 1;
      } catch (error: unknown) {
        if (
          error instanceof PositionCloseError &&
          (error.code === "POSITION_NOT_FOUND" || error.code === "POSITION_NOT_OPEN")
        ) {
          continue;
        }
        throw error;
      }
    }
    return this.#result(positions.length, restricted.size, breached.size, closedPositions);
  }

  #result(
    inspectedPositions: number,
    restrictedAccounts: number,
    breachedAccounts: number,
    closedPositions: number,
  ): NewsWindowOnsetResult {
    return Object.freeze({
      inspectedPositions,
      restrictedAccounts,
      breachedAccounts,
      closedPositions,
    });
  }
}
