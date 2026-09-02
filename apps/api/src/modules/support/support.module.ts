import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { SupportWorkspaceService } from "./application/support-workspace.service.js";
import { SupportAgentController } from "./presentation/support-agent.controller.js";
import { TraderSupportController } from "./presentation/trader-support.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [TraderSupportController, SupportAgentController],
  providers: [SupportWorkspaceService],
})
export class SupportModule {}
