import type { StaffUserId, StaffRole, ISODateString } from "@propfirm/shared";

export interface StaffLoginRequestDto {
  readonly email: string;
  readonly password?: string;
  readonly twoFactorCode?: string;
}

export interface StaffUserDto {
  readonly id: StaffUserId;
  readonly email: string;
  readonly role: StaffRole;
  readonly permissions: readonly string[];
  readonly isActive: boolean;
  readonly createdAt: ISODateString;
}

export interface CreateStaffUserRequestDto {
  readonly email: string;
  readonly role: StaffRole;
  readonly permissions: readonly string[];
}

export interface UpdateStaffUserRequestDto {
  readonly role?: StaffRole;
  readonly permissions?: readonly string[];
  readonly isActive?: boolean;
}
