import { Module } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { ChallengeReadUseCases, SubmitChallengeReviewUseCase } from "./application/index.js";
import {
  DrizzleChallengeReadPersistence,
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "./infrastructure/index.js";
import { DrizzleChallengeReviewQueryPersistence } from "./infrastructure/drizzle-challenge-review-query.persistence.js";
import { AdminChallengeReviewController } from "./presentation/admin-challenge-review.controller.js";
import { ChallengeApiController } from "./presentation/challenge-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [ChallengeApiController, AdminChallengeReviewController],
  providers: [
    {
      provide: DrizzleChallengeReviewQueryPersistence,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new DrizzleChallengeReviewQueryPersistence(clients.database),
    },
    {
      provide: SubmitChallengeReviewUseCase,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new SubmitChallengeReviewUseCase(
          new DrizzleChallengeLifecyclePersistence(clients.database),
          new DrizzleChallengeRiskBootstrap(),
          new UtcEvaluationTradingDay(),
          new SystemClock(),
          { generate: randomUUID },
        ),
    },
    {
      provide: ChallengeReadUseCases,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new ChallengeReadUseCases(new DrizzleChallengeReadPersistence(clients.database)),
    },
  ],
})
export class ChallengeModule {}
