import { decimalFromString } from "@propfirm/shared/decimal";
import type { HydratedPosition } from "../../runtime/domain/index.js";

export type ProtectiveExitReason = "STOP_LOSS" | "TAKE_PROFIT";

/** Uses the executable close side: BUY positions mark on bid, SELL positions on ask. */
export function protectiveExitReason(
  position: Pick<HydratedPosition, "side" | "stopLoss" | "takeProfit">,
  quote: Readonly<{ bid: string; ask: string }>,
): ProtectiveExitReason | null {
  const mark = decimalFromString(position.side === "BUY" ? quote.bid : quote.ask);
  const stop = position.stopLoss === null ? null : decimalFromString(position.stopLoss);
  const target = position.takeProfit === null ? null : decimalFromString(position.takeProfit);

  const stopTouched =
    stop !== null &&
    (position.side === "BUY" ? mark.lessThanOrEqualTo(stop) : mark.greaterThanOrEqualTo(stop));
  const targetTouched =
    target !== null &&
    (position.side === "BUY" ? mark.greaterThanOrEqualTo(target) : mark.lessThanOrEqualTo(target));

  // Malformed legacy levels can make both predicates true. Loss protection wins deterministically.
  if (stopTouched) return "STOP_LOSS";
  if (targetTouched) return "TAKE_PROFIT";
  return null;
}

/** One durable protective-close obligation exists per position lifetime. */
export function protectionObligationKey(accountId: string, positionId: string): string {
  return `${accountId}:${positionId}`;
}
