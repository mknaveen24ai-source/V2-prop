import type { UserId, ISODateString } from "@propfirm/shared";

export interface LoginRequestDto {
  readonly email: string;
  readonly password?: string;
  readonly twoFactorCode?: string;
}

export interface AuthTokensDto {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

export interface RegisterRequestDto {
  readonly email: string;
  readonly password?: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly country: string;
}

export interface VerifyEmailRequestDto {
  readonly token: string;
}

export interface Verify2faRequestDto {
  readonly code: string;
  readonly tempToken: string;
}

export interface ForgotPasswordRequestDto {
  readonly email: string;
}

export interface ResetPasswordRequestDto {
  readonly token: string;
  readonly newPassword?: string;
}

export interface SessionDto {
  readonly id: string;
  readonly userId: UserId;
  readonly createdAt: ISODateString;
  readonly expiresAt: ISODateString;
}
