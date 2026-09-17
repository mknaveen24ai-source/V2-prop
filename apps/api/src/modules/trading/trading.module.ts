import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TradingService } from "./application/trading.service.js";
import { EngineTradingClient } from "./infrastructure/engine-trading.client.js";
import { TradingController } from "./presentation/trading.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [TradingController],
  providers: [
    TradingService,
    { provide: EngineTradingClient, useFactory: () => new EngineTradingClient() },
  ],
})
export class TradingModule {}
