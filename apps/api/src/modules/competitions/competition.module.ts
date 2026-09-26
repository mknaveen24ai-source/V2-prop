import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AdminGovernanceModule } from "../admin-governance/admin-governance.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { AdminCompetitionsController } from "./admin-competitions.controller.js";
import { CompetitionFreeChallengeService } from "./competition-free-challenge.service.js";
import { CompetitionService } from "./competition.service.js";
import { InternalCompetitionRewardsController } from "./internal-competition-rewards.controller.js";
import { SupportCompetitionsController } from "./support-competitions.controller.js";
import { TraderCompetitionsController } from "./trader-competitions.controller.js";

@Module({
  imports: [AuthModule, AdminGovernanceModule],
  controllers: [
    TraderCompetitionsController,
    AdminCompetitionsController,
    SupportCompetitionsController,
    InternalCompetitionRewardsController,
  ],
  providers: [
    {
      provide: CompetitionService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new CompetitionService(clients),
    },
    {
      provide: CompetitionFreeChallengeService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new CompetitionFreeChallengeService(clients),
    },
  ],
  exports: [CompetitionService],
})
export class CompetitionModule {}
