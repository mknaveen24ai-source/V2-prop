import { decimalFromString } from "@propfirm/shared/decimal";
import { challengeError } from "./challenge-domain.js";

export function challengeResetPrice(
  basePrice: string,
  resetPnl: string,
  phaseNumber: number,
): string {
  const base = decimalFromString(basePrice);
  const pnl = decimalFromString(resetPnl);
  if (!base.isPositive()) {
    throw challengeError("CHALLENGE_RESET_PRICE_INVALID", "Challenge base price must be positive");
  }
  if (pnl.lessThanOrEqualTo(0)) return base.toFixed(8);

  const multiplier = phaseNumber === 1 ? 10 : phaseNumber === 2 ? 20 : phaseNumber === 3 ? 30 : 0;
  if (multiplier === 0) {
    throw challengeError("STATE_CONFLICT", `Challenge phase ${phaseNumber} is invalid`);
  }
  return base.times(multiplier).toFixed(8);
}
