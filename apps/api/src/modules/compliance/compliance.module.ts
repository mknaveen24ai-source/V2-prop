import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { DrizzleKycService } from "./infrastructure/index.js";
import { AdminKycApiController } from "./presentation/admin-kyc-api.controller.js";
import { TraderKycApiController } from "./presentation/trader-kyc-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [TraderKycApiController, AdminKycApiController],
  providers: [
    {
      provide: DrizzleKycService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new DrizzleKycService(clients.database),
    },
  ],
})
export class ComplianceModule {}
