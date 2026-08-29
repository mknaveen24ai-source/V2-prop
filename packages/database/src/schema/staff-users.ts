import type { StaffUserId, StaffRole } from "@propfirm/shared";

export interface StaffUserEntity {
  readonly id: StaffUserId;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: StaffRole;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
