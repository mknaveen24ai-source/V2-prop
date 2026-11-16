import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { PayoutProceedService } from "./application/payout-proceed-service.js";
import { ComplianceCoreModule } from "../compliance/compliance-core.module.js";
import { COMPLIANCE_GATES, type ComplianceGates } from "../compliance/infrastructure/index.js";
import { FraudModule } from "../fraud/fraud.module.js";
import { createPayoutReleaseGate } from "./infrastructure/payout-release-gate.js";
import {
  DrizzleCompetitionPrizePayoutService,
  DrizzleUniversalPayoutService,
} from "./infrastructure/index.js";
import { PayoutChainReconciliationService } from "./infrastructure/payout-chain-reconciliation.service.js";
import { PayoutFirmWalletStartupCheck } from "./infrastructure/payout-firm-wallet-startup-check.js";
import { AdminPayoutReconciliationController } from "./presentation/admin-payout-reconciliation.controller.js";
import { InternalPayoutReconciliationController } from "./presentation/internal-payout-reconciliation.controller.js";
import {
  AdminPayoutApiController,
  TraderPayoutApiController,
} from "./presentation/payout-api.controller.js";

@Module({
  imports: [AuthModule, ComplianceCoreModule, FraudModule],
  controllers: [
    TraderPayoutApiController,
    AdminPayoutApiController,
    AdminPayoutReconciliationController,
    InternalPayoutReconciliationController,
  ],
  providers: [
    // P-06: production refuses to start without a valid firm wallet for every payout rail.
    {
      provide: PayoutFirmWalletStartupCheck,
      useFactory: () => new PayoutFirmWalletStartupCheck(loadApiConfig()),
    },
    {
      provide: PayoutProceedService,
      inject: [RuntimeClients, COMPLIANCE_GATES],
      useFactory: (clients: RuntimeClients, gates: ComplianceGates) =>
        new PayoutProceedService(clients.database, createPayoutReleaseGate(gates)),
    },
    {
      provide: DrizzleUniversalPayoutService,
      inject: [RuntimeClients, COMPLIANCE_GATES],
      useFactory: (clients: RuntimeClients, gates: ComplianceGates) =>
        new DrizzleUniversalPayoutService(
          clients.database,
          undefined,
          createPayoutReleaseGate(gates),
          gates,
        ),
    },
    {
      provide: PayoutChainReconciliationService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new PayoutChainReconciliationService(clients.database),
    },
    {
      provide: DrizzleCompetitionPrizePayoutService,
      inject: [RuntimeClients, COMPLIANCE_GATES],
      useFactory: (clients: RuntimeClients, gates: ComplianceGates) =>
        new DrizzleCompetitionPrizePayoutService(
          clients.database,
          undefined,
          createPayoutReleaseGate(gates),
          gates,
        ),
    },
  ],
  // Erasure reuses the payout eligibility (D-55) instead of repeating the money rule.
  exports: [DrizzleUniversalPayoutService],
})
export class PayoutsModule {}
