import type { EngineRuntime } from "../../runtime/application/index.js";
import type { EngineMarketData } from "../../market-data/application/index.js";
import type { PostgresProtectionModification } from "../infrastructure/postgres-protection-modification.js";
import {
  ProtectionModificationError,
  type ModifyProtectionCommand,
} from "../domain/protection-modification.js";
export class ProtectionModificationService {
  constructor(
    private readonly runtime: EngineRuntime,
    private readonly marketData: EngineMarketData,
    private readonly persistence: PostgresProtectionModification,
  ) {}
  modify(command: ModifyProtectionCommand) {
    return this.runtime.executeAccountCommand(command.accountId, async (account) => {
      if (account.userId !== command.userId)
        throw new ProtectionModificationError(
          "TRADING_ACCOUNT_NOT_FOUND",
          "Trading account was not found",
        );
      const result = await this.persistence.modify(command, (position) => {
        if (!account.positions.some((item) => item.id === position.id))
          throw new ProtectionModificationError(
            "POSITION_NOT_FOUND",
            "Position is unavailable in current Engine state",
          );
        const quote = this.marketData.requireTradableQuote(position.symbol);
        return position.side === "BUY" ? quote.bid : quote.ask;
      });
      const current = this.runtime.hotState
        ?.requireAccount(account.id)
        .positions.find((position) => position.id === result.positionId);
      if (current && current.version <= BigInt(result.positionVersion))
        this.runtime.hotState?.updatePosition({
          ...current,
          stopLoss: result.stopLoss,
          takeProfit: result.takeProfit,
          version: BigInt(result.positionVersion),
        });
      return result;
    });
  }
}
