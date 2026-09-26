import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AdminInsightsController } from "./admin-insights.controller.js";
import { AdminInsightsService } from "./admin-insights.service.js";
import { AdminAnalyticsService } from "./admin-analytics.service.js";

@Module({
  imports: [AuthModule],
  controllers: [AdminInsightsController],
  providers: [AdminInsightsService, AdminAnalyticsService],
})
export class AdminInsightsModule {}
