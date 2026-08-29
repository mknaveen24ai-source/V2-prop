import type { UserId, ISODateString } from "@propfirm/shared";

export interface UserDto {
  readonly id: UserId;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly country: string;
  readonly isEmailVerified: boolean;
  readonly is2faEnabled: boolean;
  readonly createdAt: ISODateString;
}

export interface UpdateUserProfileDto {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly country?: string;
}
