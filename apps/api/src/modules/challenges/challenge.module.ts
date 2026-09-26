import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { ChallengeReadUseCases } from "./application/index.js";
import { DrizzleChallengeReadPersistence } from "./infrastructure/index.js";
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
  ],
})
export class ChallengeModule {}
