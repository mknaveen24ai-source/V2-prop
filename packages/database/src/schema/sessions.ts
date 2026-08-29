import type { UserId } from "@propfirm/shared";

export interface SessionEntity {
  readonly id: string;
  readonly userId: UserId;
  readonly tokenHash: string;
  readonly ipAddress: string;
  readonly userAgent: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}
