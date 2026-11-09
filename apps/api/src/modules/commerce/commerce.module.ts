import { CouponService } from "../coupons/coupon-service.js";
import { AdminCouponController } from "../coupons/admin-coupon.controller.js";
import { BillingReadService } from "../billing/billing-read-service.js";
import { BillingViewsController } from "../billing/billing-views.controller.js";
import { AdminBillingController } from "../billing/admin-billing.controller.js";
import { InitiateBillingPayment } from "../billing/initiate-billing-payment.js";
import { BillingRouter } from "../billing/billing-router.js";
import type { BillingPort } from "../billing/billing-port.js";
import { BillingPaymentController } from "../billing/billing-payment.controller.js";
import { LegacyBillingReads } from "../billing/legacy-billing-reads.js";
import { LegacyBillingRetirement } from "../billing/legacy-billing-retirement.js";
import { RollingBillingModule } from "../billing/rolling-billing.module.js";
import { RollingBillingService } from "../billing/rolling-billing-service.js";
import { randomUUID } from "node:crypto";
import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import {
  MockPaymentProvider,
  NowPaymentsPaymentProvider,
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
  ProcessPaymentInboxUseCase,
  ReceivePaymentIpnUseCase,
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
import { NowPaymentsIpnController } from "./presentation/nowpayments-ipn.controller.js";
import { CommerceApiController } from "./presentation/commerce-api.controller.js";
import { PaymentApiController } from "./presentation/payment-api.controller.js";

/** The local mock offers these coins (the NP-R3 template); real providers require explicit config. */
const MOCK_ACCEPTED_COINS = Object.freeze([
  Object.freeze({ code: "btc", asset: "BTC", network: "BITCOIN_MAINNET" }),
  Object.freeze({ code: "usdttrc20", asset: "USDT", network: "TRON_TRC20" }),
] as const);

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
  imports: [AuthModule, ComplianceCoreModule, PoliciesModule, RollingBillingModule],
  controllers: [
    CommerceApiController,
    BillingPaymentController,
    BillingViewsController,
    AdminBillingController,
    AdminCouponController,
    AdminInventoryApiController,
    AdminBundleApiController,
    PaymentApiController,
    AdminPaymentApiController,
    NowPaymentsIpnController,
    InternalPaymentReconciliationController,
  ],
  providers: [
    {
      provide: CouponService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new CouponService(clients.database),
    },
    {
      // Legacy history is read-only after the cutover: no legacy service can write through a GET.
      provide: BillingReadService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new BillingReadService(
          clients.database,
          new LegacyBillingReads(clients.database, new SystemClock()),
        ),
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
      // Phase 9 (design R8): a legacy obligation can no longer be issued, and a late confirmation of
      // an invoice issued before the cutover is held for review. It is also the S7-R1 gate for late
      // confirmations of standalone purchases.
      provide: LegacyBillingRetirement,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new LegacyBillingRetirement(clients.database, new SystemClock()),
    },
    {
      // Sole-writer rule (Phase 5 design 1.2, Phase 9 cutover): rolling billing is the only writer.
      // The rolling side is the module's single RollingBillingService, never null in production.
      provide: BILLING_PORT,
      inject: [LegacyBillingRetirement, RollingBillingService],
      useFactory: (legacy: LegacyBillingRetirement, rolling: RollingBillingService): BillingPort =>
        new BillingRouter(legacy, rolling),
    },
    {
      provide: InitiateBillingPayment,
      inject: [BILLING_PORT, PAYMENT_PERSISTENCE, PAYMENT_PROVIDER, PAYMENT_POLICY],
      useFactory: (
        billing: BillingPort,
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        policy: PaymentPolicy,
      ) => new InitiateBillingPayment(billing, persistence, provider, policy),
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
        const nowpayments = config.payment.nowpayments;
        const {
          apiKey,
          ipnSecret,
          ipnCallbackUrl,
          successUrl,
          cancelUrl,
          partiallyPaidUrl,
          authEmail,
          authPassword,
        } = nowpayments;
        if (
          apiKey === null ||
          ipnSecret === null ||
          ipnCallbackUrl === null ||
          successUrl === null ||
          cancelUrl === null
        ) {
          throw new Error("NOWPAYMENTS_CONFIGURATION_INVALID");
        }
        return new NowPaymentsPaymentProvider({
          baseUrl: nowpayments.baseUrl,
          apiKey,
          ipnSecret,
          ipnSignatureProfile: nowpayments.ipnSignatureProfile ?? undefined,
          ipnMaxBodyBytes: config.payment.webhookMaximumBodyBytes,
          authEmail: authEmail ?? undefined,
          authPassword: authPassword ?? undefined,
          ipnCallbackUrl,
          successUrl,
          cancelUrl,
          partiallyPaidUrl: partiallyPaidUrl ?? undefined,
          isFixedRate: nowpayments.fixedRate,
          isFeePaidByUser: nowpayments.feePaidByUser,
          timeoutMilliseconds: nowpayments.requestTimeoutMilliseconds,
          maxResponseBytes: nowpayments.maxResponseBytes,
          createEnabled: nowpayments.createEnabled,
        });
      },
    },
    {
      provide: PAYMENT_POLICY,
      inject: [PAYMENT_PROVIDER],
      useFactory: (provider: PaymentProvider): PaymentPolicy => {
        const config = loadApiConfig();
        const nowpayments = config.payment.nowpayments;
        return Object.freeze({
          sourceCurrency: config.payment.sourceCurrency,
          // The stored provider identity is the active port's id (NOWPAYMENTS or MOCK).
          providerId: provider.id,
          acceptedCoins: Object.freeze(
            (nowpayments.payCurrencies.length === 0 && config.payment.provider === "mock"
              ? MOCK_ACCEPTED_COINS
              : nowpayments.payCurrencies
            ).map((coin) =>
              Object.freeze({ code: coin.code, asset: coin.asset, network: coin.network }),
            ),
          ),
          checkoutTtlMinutes: nowpayments.checkoutTtlMinutes,
          // The mock is local/test only and is always allowed to create.
          createEnabled: config.payment.provider === "mock" ? true : nowpayments.createEnabled,
          pendingPollSeconds: config.payment.reconciliation.pendingPollSeconds,
          lateWatchSeconds: nowpayments.lateWatchHours * 3_600,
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
      inject: [
        PAYMENT_PERSISTENCE,
        FulfillPaidChallengeOrderUseCase,
        PAYMENT_POLICY,
        BILLING_PORT,
        LegacyBillingRetirement,
      ],
      useFactory: (
        persistence: PaymentPersistencePort,
        fulfillment: FulfillPaidChallengeOrderUseCase,
        policy: PaymentPolicy,
        billing: BillingPort,
        retirement: LegacyBillingRetirement,
      ) =>
        new PaymentSettlementService(
          persistence,
          fulfillment,
          policy,
          new SystemClock(),
          billing,
          retirement,
        ),
    },
    {
      provide: ReconcilePaymentsUseCase,
      inject: [PAYMENT_PERSISTENCE, PAYMENT_PROVIDER, PaymentSettlementService, PAYMENT_POLICY],
      useFactory: (
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        settlement: PaymentSettlementService,
        policy: PaymentPolicy,
      ) => {
        const config = loadApiConfig();
        return new ReconcilePaymentsUseCase(persistence, provider, settlement, new SystemClock(), {
          ...config.payment.reconciliation,
          lateWatchSeconds: policy.lateWatchSeconds,
        });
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
      provide: ReceivePaymentIpnUseCase,
      inject: [PAYMENT_PERSISTENCE, PAYMENT_PROVIDER],
      useFactory: (persistence: PaymentPersistencePort, provider: PaymentProvider) => {
        const config = loadApiConfig();
        return new ReceivePaymentIpnUseCase(
          persistence,
          provider,
          new SystemClock(),
          config.payment.webhookMaximumBodyBytes,
        );
      },
    },
    {
      provide: ProcessPaymentInboxUseCase,
      inject: [PAYMENT_PERSISTENCE, PAYMENT_PROVIDER, PaymentSettlementService],
      useFactory: (
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        settlement: PaymentSettlementService,
      ) => {
        const config = loadApiConfig();
        return new ProcessPaymentInboxUseCase(
          persistence,
          provider,
          settlement,
          new SystemClock(),
          {
            batchSize: config.payment.reconciliation.batchSize,
            claimTtlSeconds: config.payment.reconciliation.claimTtlSeconds,
            maximumConsecutiveFailures: config.payment.reconciliation.maximumConsecutiveFailures,
            baseBackoffSeconds: config.payment.reconciliation.baseBackoffSeconds,
          },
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
