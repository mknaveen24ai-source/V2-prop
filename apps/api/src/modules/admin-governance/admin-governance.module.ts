import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AdminGovernanceController } from "./admin-governance.controller.js";
import { AdminGovernanceService } from "./admin-governance.service.js";
import { AdminPrivilegedActionPolicy } from "./admin-privileged-action.policy.js";
import { AdminBreakGlassService } from "./admin-break-glass.service.js";
import { AdminBalanceService } from "./admin-balance.service.js";
import { EngineTradingClient } from "../trading/infrastructure/engine-trading.client.js";

@Module({
  imports: [AuthModule],
  controllers: [AdminGovernanceController],
  providers: [
    AdminGovernanceService,
    AdminPrivilegedActionPolicy,
    AdminBreakGlassService,
    AdminBalanceService,
    { provide: EngineTradingClient, useFactory: () => new EngineTradingClient() },
  ],
  exports: [AdminPrivilegedActionPolicy],
})
export class AdminGovernanceModule {}
