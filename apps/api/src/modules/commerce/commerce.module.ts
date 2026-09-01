import { randomUUID } from "node:crypto";
import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  ConfiguredBrokerTradingDay,
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
} from "../challenges/infrastructure/index.js";
import { CommerceApiUseCases, CreateChallengeOrderUseCase } from "./application/index.js";
import {
  CanonicalChallengeRuleSnapshotProvider,
  DrizzleCommercePersistence,
  DrizzleCommerceReadPersistence,
} from "./infrastructure/index.js";
import { CommerceApiController } from "./presentation/commerce-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [CommerceApiController],
  providers: [
    {
      provide: CommerceApiUseCases,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => {
        const config = loadApiConfig();
        const lifecycle = new DrizzleChallengeLifecyclePersistence(clients.database);
        const challengeCreation = new CreateChallengeUseCase(
          lifecycle,
          new DrizzleChallengeRiskBootstrap(),
          new ConfiguredBrokerTradingDay(config.brokerTimeZone),
          new SystemClock(),
          { generate: randomUUID },
        );
        const rules = new CanonicalChallengeRuleSnapshotProvider();
        return new CommerceApiUseCases(
          new DrizzleCommerceReadPersistence(clients.database),
          new CreateChallengeOrderUseCase(
            new DrizzleCommercePersistence(clients.database),
            challengeCreation,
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
