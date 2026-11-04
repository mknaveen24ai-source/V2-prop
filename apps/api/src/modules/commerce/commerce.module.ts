import { CouponService } from "../coupons/coupon-service.js";
import { AdminCouponController } from "../coupons/admin-coupon.controller.js";
import { BillingReadService } from "../billing/billing-read-service.js";
import { BillingViewsController } from "../billing/billing-views.controller.js";
import { AdminBillingController } from "../billing/admin-billing.controller.js";
import { WeeklyBillingCalendar } from "@propfirm/shared/time";
import { WeeklyBillingService } from "../billing/weekly-billing-service.js";
import { InitiateBillingPayment } from "../billing/initiate-billing-payment.js";
import { BillingRouter } from "../billing/billing-router.js";
import type { BillingPort } from "../billing/billing-port.js";
import { BillingApiController } from "../billing/billing-api.controller.js";
import { randomUUID } from "node:crypto";
import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import {
  MockPaymentProvider,
  PlisioPaymentProvider,
  type PaymentProvider,
} from "@propfirm/providers";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { ComplianceCoreModule } from "../compliance/compliance-core.module.js";
import { PoliciesModule } from "../policies/policies.module.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import {
  AdminPaymentOperationsUseCases,
  CommerceApiUseCases,
  CreateChallengeOrderUseCase,
  FulfillPaidChallengeOrderUseCase,
  GetChallengePaymentStatusUseCase,
  InitiateChallengePaymentUseCase,
  PaymentSettlementService,
  ProcessPlisioCallbackUseCase,
  ReconcilePaymentsUseCase,
  ManualBundleFulfillmentUseCase,
  type PaymentPersistencePort,
} from "./application/index.js";
import type { PaymentPolicy } from "./domain/index.js";
import {
  DrizzleActiveChallengeRuleResolver,
  DrizzleCommercePersistence,
  DrizzleCommerceReadPersistence,
  DrizzlePaymentPersistence,
  DrizzleInventoryAdministration,
  DrizzleBundleAdministration,
  ChallengeInventoryReservationReaper,
} from "./infrastructure/index.js";
import { AdminPaymentApiController } from "./presentation/admin-payment-api.controller.js";
import { AdminInventoryApiController } from "./presentation/admin-inventory-api.controller.js";
import { AdminBundleApiController } from "./presentation/admin-bundle-api.controller.js";
import { InternalPaymentReconciliationController } from "./presentation/internal-payment-reconciliation.controller.js";
import { PlisioCallbackController } from "./presentation/plisio-callback.controller.js";
import { CommerceApiController } from "./presentation/commerce-api.controller.js";
import { PaymentApiController } from "./presentation/payment-api.controller.js";

const PAYMENT_PROVIDER = Symbol("PAYMENT_PROVIDER");
const PAYMENT_PERSISTENCE = Symbol("PAYMENT_PERSISTENCE");
const BILLING_PORT = Symbol("BILLING_PORT");
const PAYMENT_POLICY = Symbol("PAYMENT_POLICY");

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
    CommerceApiController,
    BillingApiController,
    BillingViewsController,
    AdminBillingController,
    AdminCouponController,
    AdminInventoryApiController,
    AdminBundleApiController,
    PaymentApiController,
    AdminPaymentApiController,
    PlisioCallbackController,
    InternalPaymentReconciliationController,
  ],
  providers: [
    {
      provide: CouponService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new CouponService(clients.database),
    },
    {
      provide: BillingReadService,
      inject: [RuntimeClients, WeeklyBillingService],
      useFactory: (clients: RuntimeClients, billing: WeeklyBillingService) =>
        new BillingReadService(clients.database, billing),
    },
    ChallengeInventoryReservationReaper,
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
      provide: WeeklyBillingService,
      inject: [RuntimeClients, CreateChallengeOrderUseCase],
      useFactory: (clients: RuntimeClients, orders: CreateChallengeOrderUseCase) =>
        new WeeklyBillingService(
          clients.database,
          new WeeklyBillingCalendar(new SystemClock()),
          orders,
        ),
    },
    {
      // Sole-writer rule (Phase 5 design 1.2): the only live wiring. The second argument stays null
      // until Phase 9 registers the new billing module, so no other obligation shape can settle.
      provide: BILLING_PORT,
      inject: [WeeklyBillingService],
      useFactory: (billing: WeeklyBillingService): BillingPort => new BillingRouter(billing, null),
    },
    {
      provide: InitiateBillingPayment,
      inject: [BILLING_PORT, PAYMENT_PERSISTENCE, PAYMENT_PROVIDER],
      useFactory: (
        billing: BillingPort,
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
      ) => new InitiateBillingPayment(billing, persistence, provider),
    },
    {
      provide: DrizzleInventoryAdministration,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new DrizzleInventoryAdministration(clients.database),
    },
    {
      provide: DrizzleBundleAdministration,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new DrizzleBundleAdministration(clients.database),
    },
    {
      provide: PAYMENT_PROVIDER,
      useFactory: (): PaymentProvider => {
        const config = loadApiConfig();
        if (config.payment.provider === "mock") {
          return new MockPaymentProvider({
            clock: new SystemClock(),
            ...(config.payment.mockCallbackSecret === null
              ? {}
              : { apiKey: config.payment.mockCallbackSecret }),
          });
        }
        const {
          baseUrl,
          apiKey,
          callbackUrl,
          successUrl,
          failureUrl,
          expireMinutes,
          allowedPsysCids,
        } = config.payment.plisio;
        if (apiKey === null || callbackUrl === null || successUrl === null || failureUrl === null) {
          throw new Error("PLISIO_CONFIGURATION_INVALID");
        }
        return new PlisioPaymentProvider({
          baseUrl,
          apiKey,
          callbackUrl,
          successUrl,
          failureUrl,
          expireMinutes,
          allowedPsysCids,
          timeoutMilliseconds: config.payment.requestTimeoutMilliseconds,
        });
      },
    },
    {
      provide: PAYMENT_POLICY,
      useFactory: (): PaymentPolicy => {
        const config = loadApiConfig();
        return Object.freeze({
          sourceCurrency: config.payment.sourceCurrency,
          reconciliationStaleSeconds: config.payment.reconciliation.staleAfterSeconds,
        });
      },
    },
    {
      provide: PAYMENT_PERSISTENCE,
      inject: [RuntimeClients, BILLING_PORT],
      useFactory: (clients: RuntimeClients, billing: BillingPort): PaymentPersistencePort =>
        new DrizzlePaymentPersistence(clients.database, billing),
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
      provide: ManualBundleFulfillmentUseCase,
      inject: [RuntimeClients, FulfillPaidChallengeOrderUseCase],
      useFactory: (clients: RuntimeClients, fulfillment: FulfillPaidChallengeOrderUseCase) =>
        new ManualBundleFulfillmentUseCase(clients.database, fulfillment),
    },
    {
      provide: PaymentSettlementService,
      inject: [PAYMENT_PERSISTENCE, FulfillPaidChallengeOrderUseCase, PAYMENT_POLICY, BILLING_PORT],
      useFactory: (
        persistence: PaymentPersistencePort,
        fulfillment: FulfillPaidChallengeOrderUseCase,
        policy: PaymentPolicy,
        billing: BillingPort,
      ) =>
        new PaymentSettlementService(persistence, fulfillment, policy, new SystemClock(), billing),
    },
    {
      provide: ReconcilePaymentsUseCase,
      inject: [PAYMENT_PERSISTENCE, PAYMENT_PROVIDER, PaymentSettlementService],
      useFactory: (
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        settlement: PaymentSettlementService,
      ) => {
        const config = loadApiConfig();
        return new ReconcilePaymentsUseCase(
          persistence,
          provider,
          settlement,
          new SystemClock(),
          config.payment.reconciliation,
        );
      },
    },
    {
      provide: AdminPaymentOperationsUseCases,
      inject: [PAYMENT_PERSISTENCE, ReconcilePaymentsUseCase, FulfillPaidChallengeOrderUseCase],
      useFactory: (
        persistence: PaymentPersistencePort,
        reconciliation: ReconcilePaymentsUseCase,
        fulfillment: FulfillPaidChallengeOrderUseCase,
      ) =>
        new AdminPaymentOperationsUseCases(
          persistence,
          reconciliation,
          fulfillment,
          new SystemClock(),
        ),
    },
    {
      provide: InitiateChallengePaymentUseCase,
      inject: [PAYMENT_PERSISTENCE, PAYMENT_PROVIDER, PAYMENT_POLICY],
      useFactory: (
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        policy: PaymentPolicy,
      ) =>
        new InitiateChallengePaymentUseCase(persistence, provider, policy, new SystemClock(), {
          generate: randomUUID,
        }),
    },
    {
      provide: GetChallengePaymentStatusUseCase,
      inject: [PAYMENT_PERSISTENCE],
      useFactory: (persistence: PaymentPersistencePort) =>
        new GetChallengePaymentStatusUseCase(persistence),
    },
    {
      provide: ProcessPlisioCallbackUseCase,
      inject: [PAYMENT_PERSISTENCE, PAYMENT_PROVIDER, PaymentSettlementService],
      useFactory: (
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        settlement: PaymentSettlementService,
      ) => {
        const config = loadApiConfig();
        return new ProcessPlisioCallbackUseCase(
          persistence,
          provider,
          settlement,
          new SystemClock(),
          config.payment.webhookMaximumBodyBytes,
        );
      },
    },
    {
      provide: CommerceApiUseCases,
      inject: [RuntimeClients, CreateChallengeOrderUseCase],
      useFactory: (clients: RuntimeClients, orders: CreateChallengeOrderUseCase) =>
        new CommerceApiUseCases(
          new DrizzleCommerceReadPersistence(clients.database),
          orders,
          new DrizzleActiveChallengeRuleResolver(clients.database),
        ),
    },
  ],
})
export class CommerceModule {}
