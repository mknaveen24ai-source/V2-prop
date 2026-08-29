import type { UserId } from "@propfirm/shared";

export interface NotificationEntity {
  readonly id: string;
  readonly userId: UserId;
  readonly type: string;
  readonly title: string;
  readonly message: string;
  readonly isRead: boolean;
  readonly createdAt: Date;
}
