/**
 * Admin affiliate CONFIGURATION module (PV-ROLLING-MODEL-002 Phase 8, design 5.3).
 *
 * Composes ONLY `AdminAffiliateConfigController` and the services it injects. It deliberately does
 * not import `AffiliateModule`, `ComplianceCoreModule` or `AffiliateWithdrawalService`, and registers
 * neither `AdminAffiliateController` (withdrawal queue, decisions, attempts) nor
 * `AffiliateWithdrawalController` (own-account withdrawals): those stay staged until Phase 9. The
 * coordinator registers this module in `app.module.ts`; `rolling-inertness.test.ts` and
 * `admin-affiliate-config.inertness.test.ts` pin that no withdrawal or finance-dispatch route is
 * reachable through it.
 */
import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { AdminAffiliateConfigController } from "./admin-affiliate-config.controller.js";
import { AdminAffiliateReadService } from "./admin-affiliate-read-service.js";
import { AffiliateCategoryPolicyService } from "./affiliate-category-policy-service.js";
import { AffiliateDiscountService } from "./affiliate-discount-service.js";
import { AffiliateOverrideService } from "./affiliate-override-service.js";
import { AffiliatePricingService } from "./affiliate-pricing-service.js";

@Module({
  imports: [AuthModule],
  controllers: [AdminAffiliateConfigController],
  providers: [
    {
      provide: AdminAffiliateReadService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new AdminAffiliateReadService(clients.database),
    },
    {
      provide: AffiliateOverrideService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new AffiliateOverrideService(clients.database),
    },
    {
      provide: AffiliateDiscountService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new AffiliateDiscountService(clients.database),
    },
    {
      provide: AffiliateCategoryPolicyService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new AffiliateCategoryPolicyService(clients.database),
    },
    {
      provide: AffiliatePricingService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new AffiliatePricingService(clients.database),
    },
  ],
})
export class AdminAffiliateConfigModule {}
