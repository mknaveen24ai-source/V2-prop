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
    void message;
    return Promise.resolve();
  }
}
