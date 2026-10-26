import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { PolicyService } from "./application/index.js";
import { AdminPolicyApiController } from "./presentation/admin-policy-api.controller.js";
import { PolicyAcceptanceGuard } from "./presentation/policy-acceptance.guard.js";
import { PublicPolicyApiController } from "./presentation/public-policy-api.controller.js";
import { TraderPolicyApiController } from "./presentation/trader-policy-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [PublicPolicyApiController, TraderPolicyApiController, AdminPolicyApiController],
  providers: [
    {
      provide: PolicyService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new PolicyService(clients.database),
    },
    { provide: APP_GUARD, useClass: PolicyAcceptanceGuard },
  ],
  exports: [PolicyService],
})
export class PoliciesModule {}
