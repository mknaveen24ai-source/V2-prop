/**
 * Rolling billing module (PV-ROLLING-MODEL-002 Phase 5, design 1.2, 4.4, 6; registered in Phase 9).
 *
 * `CommerceModule` imports this module and injects its single `RollingBillingService` into
 * `BillingRouter(LegacyBillingRetirement, RollingBillingService)`, so the payment pipeline settles a
 * rolling obligation with exactly the service the HTTP controllers issue it with. It also serves the
 * rolling trader and Admin controllers and the capability read (`GET /billing/capabilities`,
 * `GET /admin/billing/capabilities`). The module composes the order and fulfillment use cases the
 * rolling service needs (the same constructions `CommerceModule` uses, recorded as DEV-1 of Phase 9
 * U3: sharing them would make `CommerceModule` and this module import each other).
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
import {
  AdminBillingCapabilityController,
  BillingCapabilityController,
} from "./billing-capability.controller.js";
import { BillingCapabilityService } from "./billing-capability-service.js";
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
    BillingCapabilityController,
    AdminBillingCapabilityController,
  ],
  providers: [
    {
      provide: BillingCapabilityService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new BillingCapabilityService(clients.database),
    },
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
  exports: [RollingBillingService],
})
export class RollingBillingModule {}
