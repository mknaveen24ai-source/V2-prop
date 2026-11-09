import { Module } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AccountLifecycleReadModule } from "../account-lifecycle/account-lifecycle-read.module.js";
import { AuthModule } from "../auth/auth.module.js";
import {
  ChallengeReadUseCases,
  SubmitChallengeReviewUseCase,
  RequestChallengeCompletionReviewUseCase,
} from "./application/index.js";
import {
  DrizzleChallengeReadPersistence,
  DrizzleChallengeLifecyclePersistence,
} from "./infrastructure/index.js";
import { AdminPhaseHistoryReadService } from "./application/admin-phase-history-read.service.js";
import { QualificationResolveService } from "./infrastructure/qualification-resolve.service.js";
import { DrizzleChallengeReviewQueryPersistence } from "./infrastructure/drizzle-challenge-review-query.persistence.js";
import { AdminChallengeReviewController } from "./presentation/admin-challenge-review.controller.js";
import { AdminPhaseHistoryController } from "./presentation/admin-phase-history.controller.js";
import { AdminQualificationResolveController } from "./presentation/admin-qualification-resolve.controller.js";
import { ChallengeApiController } from "./presentation/challenge-api.controller.js";
import { InternalChallengeCompletionController } from "./presentation/internal-challenge-completion.controller.js";

@Module({
  imports: [AuthModule, AccountLifecycleReadModule],
  controllers: [
    ChallengeApiController,
    AdminChallengeReviewController,
    AdminPhaseHistoryController,
    AdminQualificationResolveController,
    InternalChallengeCompletionController,
  ],
  providers: [
    AdminPhaseHistoryReadService,
    QualificationResolveService,
    {
      provide: RequestChallengeCompletionReviewUseCase,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new RequestChallengeCompletionReviewUseCase(
          new DrizzleChallengeLifecyclePersistence(clients.database),
          new SystemClock(),
        ),
    },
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
