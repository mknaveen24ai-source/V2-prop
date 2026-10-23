import { Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { encryptAuthEmail } from "@propfirm/shared/auth-email";

export const AUTH_TOKEN_DELIVERY = Symbol("AUTH_TOKEN_DELIVERY");

export interface AuthTokenDeliveryMessage {
  readonly kind: "EMAIL_VERIFICATION" | "PASSWORD_RESET" | "ADMIN_INVITATION" | "ACCOUNT_EXISTS";
  readonly recipientEmail: string;
  readonly secret: string;
  readonly expiresAt: Date;
}

export interface AuthTokenDeliveryPort {
  prepare(message: AuthTokenDeliveryMessage): string;
}

@Injectable()
export class ConfiguredAuthTokenDelivery implements AuthTokenDeliveryPort {
  private readonly config = loadApiConfig().authEmail;

  prepare(message: AuthTokenDeliveryMessage): string {
    return encryptAuthEmail(
      { ...message, expiresAt: message.expiresAt.toISOString() },
      this.config.encryptionKeyBase64,
    );
  }
}
