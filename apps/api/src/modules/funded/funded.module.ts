import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { DrizzleUniversalFundedService } from "./infrastructure/index.js";
import {
  AdminUniversalFundedController,
  TraderUniversalFundedController,
} from "./presentation/universal-funded-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [TraderUniversalFundedController, AdminUniversalFundedController],
  providers: [
    {
      provide: DrizzleUniversalFundedService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new DrizzleUniversalFundedService(clients.database),
    },
  ],
  exports: [DrizzleUniversalFundedService],
})
export class FundedModule {}
