import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { UserApiService } from "./application/user-api.service.js";
import { AdminUsersController } from "./presentation/admin-users.controller.js";
import { TraderUserController } from "./presentation/trader-user.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [TraderUserController, AdminUsersController],
  providers: [UserApiService],
})
export class UsersModule {}
