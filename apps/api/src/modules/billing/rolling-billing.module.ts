/**
 * Rolling billing module (PV-ROLLING-MODEL-002 Phase 5, design 1.2, 4.4, 6).
 *
 * NOT imported by `app.module.ts` or `commerce.module.ts` (`RBS-INERT-1`): until Phase 9 the only
 * live billing wiring is `BillingRouter(WeeklyBillingService, null)` in `CommerceModule`, so no
 * rolling obligation can be issued or settled in production. This module composes the rolling
 * service with its own order and fulfillment use cases (the same ones `CommerceModule` builds) so
 * its controllers can be exercised through their own test host.
 */
import { randomUUID } from "node:crypto";
import { Module } from "@nestjs/common";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AffiliatePricingService } from "../affiliates/affiliate-pricing-service.js";
import { AuthModule } from "../auth/auth.module.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import {
  CreateChallengeOrderUseCase,
  FulfillPaidChallengeOrderUseCase,
} from "../commerce/application/index.js";
import {
  DrizzleActiveChallengeRuleResolver,
  DrizzleCommercePersistence,
} from "../commerce/infrastructure/index.js";
import {
  FundedActivationEligibility,
  activateFundedForPaidSubscription,
} from "../funded/infrastructure/index.js";
import { ComplianceCoreModule } from "../compliance/compliance-core.module.js";
import { PoliciesModule } from "../policies/policies.module.js";
import { CouponService } from "../coupons/coupon-service.js";
import {
  AdminRollingBillingController,
  AdminRollingCouponController,
  RollingBillingController,
} from "./rolling-billing.controller.js";
import { RollingBillingService } from "./rolling-billing-service.js";

function challengeCreation(clients: RuntimeClients) {
  return new CreateChallengeUseCase(
    new DrizzleChallengeLifecyclePersistence(clients.database),
    new DrizzleChallengeRiskBootstrap(),
    new UtcEvaluationTradingDay(),
    new SystemClock(),
    { generate: randomUUID },
  );
}

@Module({
  imports: [AuthModule, ComplianceCoreModule, PoliciesModule],
  controllers: [
    RollingBillingController,
    AdminRollingBillingController,
    AdminRollingCouponController,
  ],
  providers: [
    {
      provide: CreateChallengeOrderUseCase,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new CreateChallengeOrderUseCase(
          new DrizzleCommercePersistence(clients.database),
          challengeCreation(clients),
          new DrizzleActiveChallengeRuleResolver(clients.database),
          new SystemClock(),
          { generate: randomUUID },
        ),
    },
    {
      provide: FulfillPaidChallengeOrderUseCase,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new FulfillPaidChallengeOrderUseCase(
          new DrizzleCommercePersistence(clients.database),
          challengeCreation(clients),
          new SystemClock(),
        ),
    },
    {
      provide: RollingBillingService,
      inject: [RuntimeClients, CreateChallengeOrderUseCase, FulfillPaidChallengeOrderUseCase],
      useFactory: (
        clients: RuntimeClients,
        orders: CreateChallengeOrderUseCase,
        fulfillment: FulfillPaidChallengeOrderUseCase,
      ) =>
        new RollingBillingService({
          database: clients.database,
          clock: new SystemClock(),
          orders,
          fulfillment,
          // Phase 6 (T11): D17 KYC/capacity at confirmation and the paid Funded activation.
          eligibility: new FundedActivationEligibility(),
          fundedActivation: { activate: activateFundedForPaidSubscription },
        }),
    },
    {
      provide: CouponService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new CouponService(clients.database),
    },
    {
      provide: AffiliatePricingService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new AffiliatePricingService(clients.database),
    },
  ],
})
export class RollingBillingModule {}
