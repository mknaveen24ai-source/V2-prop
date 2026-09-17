import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { RealtimeTicketService } from "./application/realtime-ticket.service.js";
import {
  InternalRealtimeTicketController,
  RealtimeAuthController,
} from "./presentation/realtime-auth.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [RealtimeAuthController, InternalRealtimeTicketController],
  providers: [RealtimeTicketService],
})
export class RealtimeAuthModule {}
