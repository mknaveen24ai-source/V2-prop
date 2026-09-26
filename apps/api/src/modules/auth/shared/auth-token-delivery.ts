import { Injectable } from "@nestjs/common";

export const AUTH_TOKEN_DELIVERY = Symbol("AUTH_TOKEN_DELIVERY");

export interface AuthTokenDeliveryMessage {
  readonly kind: "EMAIL_VERIFICATION" | "PASSWORD_RESET";
  readonly recipientEmail: string;
  readonly secret: string;
  readonly expiresAt: Date;
}

export interface AuthTokenDeliveryPort {
  deliver(message: AuthTokenDeliveryMessage): Promise<void>;
}

/** Provider adapter placeholder for the explicitly deferred email-vendor phase. */
@Injectable()
export class DeferredAuthTokenDelivery implements AuthTokenDeliveryPort {
  deliver(message: AuthTokenDeliveryMessage): Promise<void> {
    const link =
      message.kind === "EMAIL_VERIFICATION"
        ? `http://localhost:3000/verify-email?token=${message.secret}`
        : `http://localhost:3000/reset-password?token=${message.secret}`;
    console.log(
      `\n📧 [AUTH-DELIVERY] ${message.kind} -> ${message.recipientEmail}\n👉 Link: ${link}\n`,
    );
    return Promise.resolve();
  }
}
