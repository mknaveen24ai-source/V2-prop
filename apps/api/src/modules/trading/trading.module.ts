import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AccountLifecycleReadModule } from "../account-lifecycle/account-lifecycle-read.module.js";
import { TradingService } from "./application/trading.service.js";
import { TradingHistoryService } from "./application/trading-history.service.js";
import { EngineTradingClient } from "./infrastructure/engine-trading.client.js";
import { TradingController } from "./presentation/trading.controller.js";
import { TradingHistoryController } from "./presentation/trading-history.controller.js";

@Module({
  imports: [AuthModule, AccountLifecycleReadModule],
  controllers: [TradingController, TradingHistoryController],
  providers: [
    TradingService,
    TradingHistoryService,
    { provide: EngineTradingClient, useFactory: () => new EngineTradingClient() },
  ],
})
export class TradingModule {}
