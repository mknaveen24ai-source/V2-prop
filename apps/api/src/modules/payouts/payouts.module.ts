import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import {
  DrizzleCompetitionPrizePayoutService,
  DrizzleUniversalPayoutService,
} from "./infrastructure/index.js";
import {
  AdminPayoutApiController,
  TraderPayoutApiController,
} from "./presentation/payout-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [TraderPayoutApiController, AdminPayoutApiController],
  providers: [
    {
      provide: DrizzleUniversalPayoutService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new DrizzleUniversalPayoutService(clients.database),
    },
    {
      provide: DrizzleCompetitionPrizePayoutService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new DrizzleCompetitionPrizePayoutService(clients.database),
    },
  ],
})
export class PayoutsModule {}
