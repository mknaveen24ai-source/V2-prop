import { decimalFromString } from "@propfirm/shared/decimal";
import { symbolSpecification } from "@propfirm/shared/trading";

export interface ModifyProtectionCommand {
  readonly accountId: string;
  readonly userId: string;
  readonly positionId: string;
  readonly clientCommandId: string;
  readonly stopLoss?: string | null;
  readonly takeProfit?: string | null;
}
export interface ProtectionModificationResult {
  readonly positionId: string;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
  readonly positionVersion: string;
  readonly replayed: boolean;
}
export class ProtectionModificationError extends Error {
  override readonly name = "ProtectionModificationError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function protectionIncreasesRisk(
  position: { side: "BUY" | "SELL"; stop_loss: string | null },
  stopLoss: string | null | undefined,
): boolean {
  if (stopLoss === undefined || position.stop_loss === null) return false;
  if (stopLoss === null) return true;
  return position.side === "BUY"
    ? decimalFromString(stopLoss).lessThan(position.stop_loss)
    : decimalFromString(stopLoss).greaterThan(position.stop_loss);
}
export function validateProtectionLevels(
  symbol: string,
  side: "BUY" | "SELL",
  mark: string,
  levels: Pick<ModifyProtectionCommand, "stopLoss" | "takeProfit">,
): void {
  const specification = symbolSpecification(symbol);
  for (const field of ["stopLoss", "takeProfit"] as const) {
    const value = levels[field];
    if (value === undefined || value === null) continue;
    if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(value))
      throw new ProtectionModificationError(
        "INVALID_PROTECTION",
        "Use a positive canonical decimal price",
      );
    const price = decimalFromString(value);
    if (!price.greaterThan(0) || !price.modulo(specification.tickSize).equals(0))
      throw new ProtectionModificationError(
        "INVALID_PROTECTION",
        "Price does not match the symbol tick size",
      );
    const below = (field === "stopLoss") === (side === "BUY");
    if (below ? !price.lessThan(mark) : !price.greaterThan(mark))
      throw new ProtectionModificationError(
        "INVALID_PROTECTION",
        `${field} is on the wrong side of the executable mark`,
      );
  }
}
