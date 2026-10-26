import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { DrizzleUniversalPayoutService } from "../payouts/infrastructure/index.js";
import { PayoutsModule } from "../payouts/payouts.module.js";
import { PrivacyService } from "./infrastructure/privacy.service.js";
import { AdminPrivacyController } from "./presentation/admin-privacy.controller.js";
import { InternalPrivacyController } from "./presentation/internal-privacy.controller.js";
import { TraderPrivacyController } from "./presentation/trader-privacy.controller.js";

@Module({
  imports: [AuthModule, PayoutsModule],
  controllers: [TraderPrivacyController, AdminPrivacyController, InternalPrivacyController],
  providers: [
    {
      provide: PrivacyService,
      inject: [RuntimeClients, DrizzleUniversalPayoutService],
      useFactory: (clients: RuntimeClients, payouts: DrizzleUniversalPayoutService) =>
        new PrivacyService(clients.database, undefined, undefined, payouts),
    },
  ],
})
export class PrivacyModule {}
