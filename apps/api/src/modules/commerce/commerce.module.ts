import { randomUUID } from "node:crypto";
import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import {
  BtcPayPaymentProvider,
  MockPaymentProvider,
  type PaymentProvider,
} from "@propfirm/providers";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  ConfiguredBrokerTradingDay,
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
} from "../challenges/infrastructure/index.js";
import {
  AdminPaymentReviewUseCases,
  CommerceApiUseCases,
  CreateChallengeOrderUseCase,
  FulfillPaidChallengeOrderUseCase,
  GetChallengePaymentStatusUseCase,
  InitiateChallengePaymentUseCase,
  ProcessBtcPayWebhookUseCase,
  type AdminPaymentReviewPersistencePort,
  type PaymentPersistencePort,
} from "./application/index.js";
import type { PaymentNetworkPolicy } from "./domain/index.js";
import {
  CanonicalChallengeRuleSnapshotProvider,
  DrizzleCommercePersistence,
  DrizzleCommerceReadPersistence,
  DrizzlePaymentPersistence,
} from "./infrastructure/index.js";
import { AdminPaymentApiController } from "./presentation/admin-payment-api.controller.js";
import { BtcPayWebhookController } from "./presentation/btcpay-webhook.controller.js";
import { CommerceApiController } from "./presentation/commerce-api.controller.js";
import { PaymentApiController } from "./presentation/payment-api.controller.js";

const PAYMENT_PROVIDER = Symbol("PAYMENT_PROVIDER");
const PAYMENT_PERSISTENCE = Symbol("PAYMENT_PERSISTENCE");
const PAYMENT_POLICY = Symbol("PAYMENT_POLICY");

function challengeCreation(clients: RuntimeClients) {
  const config = loadApiConfig();
  return new CreateChallengeUseCase(
    new DrizzleChallengeLifecyclePersistence(clients.database),
    new DrizzleChallengeRiskBootstrap(),
    new ConfiguredBrokerTradingDay(config.brokerTimeZone),
    new SystemClock(),
    { generate: randomUUID },
  );
}

@Module({
  imports: [AuthModule],
  controllers: [
    CommerceApiController,
    PaymentApiController,
    AdminPaymentApiController,
    BtcPayWebhookController,
  ],
  providers: [
    {
      provide: PAYMENT_PROVIDER,
      useFactory: (): PaymentProvider => {
        const config = loadApiConfig();
        if (config.payment.provider === "mock") {
          return new MockPaymentProvider();
        }
        const { baseUrl, storeId, apiKey, webhookSecret } = config.payment.btcPay;
        if (baseUrl === null || storeId === null || apiKey === null || webhookSecret === null) {
          throw new Error("BTCPAY_CONFIGURATION_INVALID");
        }
        return new BtcPayPaymentProvider({
          baseUrl,
          storeId,
          apiKey,
          webhookSecret,
          timeoutMilliseconds: config.payment.requestTimeoutMilliseconds,
        });
      },
    },
    {
      provide: PAYMENT_POLICY,
      useFactory: (): PaymentNetworkPolicy => {
        const config = loadApiConfig();
        return Object.freeze({
          expectedStoreId: config.payment.btcPay.storeId ?? "mock-store",
          enabledNetworks: config.payment.enabledNetworks,
          paymentMethodIds: config.payment.paymentMethodIds,
        });
      },
    },
    {
      provide: PAYMENT_PERSISTENCE,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients): PaymentPersistencePort =>
        new DrizzlePaymentPersistence(clients.database),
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
      provide: AdminPaymentReviewUseCases,
      inject: [
        PAYMENT_PERSISTENCE,
        PAYMENT_PROVIDER,
        FulfillPaidChallengeOrderUseCase,
        PAYMENT_POLICY,
      ],
      useFactory: (
        persistence: AdminPaymentReviewPersistencePort,
        provider: PaymentProvider,
        fulfillment: FulfillPaidChallengeOrderUseCase,
        policy: PaymentNetworkPolicy,
      ) =>
        new AdminPaymentReviewUseCases(
          persistence,
          provider,
          fulfillment,
          policy,
          new SystemClock(),
        ),
    },
    {
      provide: InitiateChallengePaymentUseCase,
      inject: [PAYMENT_PERSISTENCE, PAYMENT_PROVIDER, PAYMENT_POLICY],
      useFactory: (
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        policy: PaymentNetworkPolicy,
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
      provide: ProcessBtcPayWebhookUseCase,
      inject: [
        PAYMENT_PERSISTENCE,
        PAYMENT_PROVIDER,
        FulfillPaidChallengeOrderUseCase,
        PAYMENT_POLICY,
      ],
      useFactory: (
        persistence: PaymentPersistencePort,
        provider: PaymentProvider,
        fulfillment: FulfillPaidChallengeOrderUseCase,
        policy: PaymentNetworkPolicy,
      ) =>
        new ProcessBtcPayWebhookUseCase(
          persistence,
          provider,
          fulfillment,
          policy,
          new SystemClock(),
        ),
    },
    {
      provide: CommerceApiUseCases,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => {
        const createChallenge = challengeCreation(clients);
        const rules = new CanonicalChallengeRuleSnapshotProvider();
        return new CommerceApiUseCases(
          new DrizzleCommerceReadPersistence(clients.database),
          new CreateChallengeOrderUseCase(
            new DrizzleCommercePersistence(clients.database),
            createChallenge,
            rules,
            new SystemClock(),
            { generate: randomUUID },
          ),
          rules,
        );
      },
    },
  ],
})
export class CommerceModule {}
