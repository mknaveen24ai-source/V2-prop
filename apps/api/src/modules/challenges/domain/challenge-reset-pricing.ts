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

  // A One-Step challenge has a single phase, so only phase 1 has a reset multiplier.
  if (phaseNumber !== 1) {
    throw challengeError("STATE_CONFLICT", `Challenge phase ${phaseNumber} is invalid`);
  }
  return base.times(10).toFixed(8);
}
