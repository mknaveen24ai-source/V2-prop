import type { AcceptedQuote } from "../../market-data/domain/index.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { HydratedPosition } from "../../runtime/domain/index.js";
import { protectiveExitReason, type ProtectiveExitReason } from "../domain/index.js";
import { PositionCloseError, type PositionCloseService } from "./position-close-service.js";

export interface PositionProtectionTickResult {
  readonly candidates: number;
  readonly settled: number;
  readonly raced: number;
}

/** Dispatches durable full closes only when an accepted tick touches persisted SL/TP levels. */
export class PositionProtectionService {
  constructor(
    private readonly runtime: EngineRuntime,
    private readonly positions: Pick<PositionCloseService, "close">,
  ) {}

  async onAcceptedTick(
    quote: AcceptedQuote,
    capability: unknown,
  ): Promise<PositionProtectionTickResult> {
    if (quote.qualityFlags.includes("ABNORMAL_SPREAD")) return this.#result(0, 0, 0);
    const hotState = this.runtime.hotState;
    if (hotState === null) return this.#result(0, 0, 0);

    const candidates = hotState
      .accountIdsForSymbol(quote.symbol)
      .flatMap((accountId) => {
        const account = hotState.getAccount(accountId);
        if (account === undefined || account.status !== "ACTIVE") return [];
        return account.positions
          .filter((position) => position.status === "OPEN" && position.symbol === quote.symbol)
          .map((position) => ({ position, reason: protectiveExitReason(position, quote) }));
      })
      .filter(
        (candidate): candidate is { position: HydratedPosition; reason: ProtectiveExitReason } =>
          candidate.reason !== null,
      )
      .sort(
        (left, right) =>
          left.position.tradingAccountId.localeCompare(right.position.tradingAccountId) ||
          left.position.id.localeCompare(right.position.id),
      );

    let settled = 0;
    let raced = 0;
    for (const { position, reason } of candidates) {
      try {
        await this.positions.close(
          {
            accountId: position.tradingAccountId,
            positionId: position.id,
            clientCommandId: `protection:${position.id}:${position.version.toString()}:${reason}`,
            volume: position.openVolume,
            reason,
            ...(quote.providerTimestamp === null
              ? {}
              : { occurredAt: new Date(quote.providerTimestamp) }),
          },
          capability,
        );
        settled += 1;
      } catch (error: unknown) {
        if (
          error instanceof PositionCloseError &&
          (error.code === "POSITION_NOT_FOUND" ||
            error.code === "POSITION_NOT_OPEN" ||
            error.code === "ACCOUNT_NOT_ACTIVE")
        ) {
          raced += 1;
          continue;
        }
        throw error;
      }
    }
    return this.#result(candidates.length, settled, raced);
  }

  #result(candidates: number, settled: number, raced: number): PositionProtectionTickResult {
    return Object.freeze({ candidates, settled, raced });
  }
}
