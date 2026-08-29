import type { StaffRole } from "@propfirm/shared";

export interface StaffRoleEntity {
  readonly id: string;
  readonly role: StaffRole;
  readonly description: string;
  readonly createdAt: Date;
}
