import { Module } from "@nestjs/common";
import { ManualNewsCalendar } from "@propfirm/database";
import { AuthModule } from "../auth/auth.module.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { NewsCalendarController } from "./news-calendar.controller.js";
@Module({
  imports: [AuthModule],
  controllers: [NewsCalendarController],
  providers: [
    {
      provide: ManualNewsCalendar,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new ManualNewsCalendar(clients.database),
    },
  ],
})
export class NewsCalendarModule {}
