import { randomUUID } from "node:crypto";
import { Module } from "@nestjs/common";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { ChallengeReadUseCases, CreateChallengeResetOrderUseCase } from "./application/index.js";
import {
  DrizzleChallengeReadPersistence,
  DrizzleChallengeResetOrderPersistence,
} from "./infrastructure/index.js";
import { ChallengeApiController } from "./presentation/challenge-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [ChallengeApiController],
  providers: [
    {
      provide: ChallengeReadUseCases,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new ChallengeReadUseCases(new DrizzleChallengeReadPersistence(clients.database)),
    },
    {
      provide: CreateChallengeResetOrderUseCase,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) =>
        new CreateChallengeResetOrderUseCase(
          new DrizzleChallengeResetOrderPersistence(clients.database),
          new SystemClock(),
          { generate: randomUUID },
        ),
    },
  ],
})
export class ChallengeModule {}
