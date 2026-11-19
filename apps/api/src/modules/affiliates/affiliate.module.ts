/**
 * Affiliate withdrawal module (PV-ROLLING-MODEL-002 Phase 5, registered in Phase 9).
 *
 * Registers exactly two controllers: `AdminAffiliateController` (the Admin withdrawal queue,
 * decisions and attempts) and `AffiliateWithdrawalController` (own balance and withdrawals). The
 * Admin configuration controller stays in `AdminAffiliateConfigModule`, imported here so the static
 * `GET /admin/affiliates/withdrawals` is registered BEFORE `GET /admin/affiliates/:id` (see
 * `app.module.ts` for the order the cutover test pins).
 */
import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { ComplianceCoreModule } from "../compliance/compliance-core.module.js";
import { AdminAffiliateConfigModule } from "./admin-affiliate-config.module.js";
import { AdminAffiliateController } from "./admin-affiliate.controller.js";
import { AdminAffiliateReadService } from "./admin-affiliate-read-service.js";
import { AffiliateCategoryPolicyService } from "./affiliate-category-policy-service.js";
import { AffiliateDiscountService } from "./affiliate-discount-service.js";
import { AffiliateOverrideService } from "./affiliate-override-service.js";
import { AffiliatePricingService } from "./affiliate-pricing-service.js";
import { AffiliateWithdrawalController } from "./affiliate-withdrawal.controller.js";
import { AffiliateWithdrawalService } from "./affiliate-withdrawal-service.js";

@Module({
  imports: [AuthModule, ComplianceCoreModule, AdminAffiliateConfigModule],
  controllers: [AdminAffiliateController, AffiliateWithdrawalController],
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
    {
      // The payout-destination keyring comes from the same config the payout service uses. The
      // firm wallets (P-09F) are the one argument left to the service's default constructor, which
      // reads them from the same API configuration (`configuredPayoutFirmWallets`).
      provide: AffiliateWithdrawalService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new AffiliateWithdrawalService(
          clients.database,
          loadApiConfig().dataProtection.payoutDestination,
        ),
    },
  ],
})
export class AffiliateModule {}
