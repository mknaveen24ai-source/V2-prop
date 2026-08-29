import type { UserId } from "@propfirm/shared";

export interface UserEntity {
  readonly id: UserId;
  readonly email: string;
  readonly passwordHash: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly country: string;
  readonly isEmailVerified: boolean;
  readonly is2faEnabled: boolean;
  readonly twoFactorSecret?: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
