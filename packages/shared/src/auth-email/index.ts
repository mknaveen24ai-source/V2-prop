import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface AuthEmailMessage {
  readonly kind: "EMAIL_VERIFICATION" | "PASSWORD_RESET" | "ADMIN_INVITATION";
  readonly recipientEmail: string;
  readonly secret: string;
  readonly expiresAt: string;
}

export interface AuthEmailProviderConfig {
  readonly provider: "disabled" | "resend";
  readonly from: string | null;
  readonly apiKey: string | null;
  readonly traderAppOrigin: string;
  readonly adminAppOrigin: string;
  readonly requestTimeoutMilliseconds: number;
}

export class AuthEmailDeliveryError extends Error {
  override readonly name = "AuthEmailDeliveryError";
  readonly code = "AUTH_DELIVERY_UNAVAILABLE";

  constructor() {
    super("Authentication email could not be sent");
  }
}

function deliveryLink(message: AuthEmailMessage, config: AuthEmailProviderConfig): string {
  const [origin, path] =
    message.kind === "ADMIN_INVITATION"
      ? [config.adminAppOrigin, "/invitation"]
      : [
          config.traderAppOrigin,
          message.kind === "EMAIL_VERIFICATION" ? "/verify-email" : "/reset-password",
        ];
  const url = new URL(path, origin);
  url.hash = new URLSearchParams({ token: message.secret }).toString();
  return url.toString();
}

export async function sendAuthEmail(
  message: AuthEmailMessage,
  config: AuthEmailProviderConfig,
  idempotencyKey: string,
  fetchImplementation: typeof fetch = fetch,
): Promise<void> {
  if (
    config.provider !== "resend" ||
    config.from === null ||
    config.apiKey === null ||
    new Date(message.expiresAt).getTime() <= Date.now()
  ) {
    throw new AuthEmailDeliveryError();
  }
  const purpose = {
    EMAIL_VERIFICATION: ["Verify your PIPZORA email", "Verify your email"],
    PASSWORD_RESET: ["Reset your PIPZORA password", "Reset your password"],
    ADMIN_INVITATION: ["Accept your PIPZORA Admin invitation", "Set up your Admin access"],
  }[message.kind];
  try {
    const response = await fetchImplementation("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: config.from,
        to: [message.recipientEmail],
        subject: purpose[0],
        text: `${purpose[1]} using this link: ${deliveryLink(message, config)}\n\nThis link expires at ${message.expiresAt}.`,
      }),
      signal: AbortSignal.timeout(config.requestTimeoutMilliseconds),
    });
    const receipt: unknown = await response.json();
    if (
      !response.ok ||
      typeof receipt !== "object" ||
      receipt === null ||
      !("id" in receipt) ||
      typeof receipt.id !== "string" ||
      receipt.id.length === 0
    ) {
      throw new AuthEmailDeliveryError();
    }
  } catch {
    // Provider failures may echo the token-bearing request body.
    throw new AuthEmailDeliveryError();
  }
}

function keyFromBase64(encoded: string): Buffer {
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("AUTH_EMAIL_ENCRYPTION_KEY_INVALID");
  return key;
}

export function encryptAuthEmail(message: AuthEmailMessage, encodedKey: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFromBase64(encodedKey), nonce);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(message), "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), encrypted]
    .map((part) => part.toString("base64url"))
    .join(".");
}

export function decryptAuthEmail(encrypted: string, encodedKey: string): AuthEmailMessage {
  const parts = encrypted.split(".");
  if (parts.length !== 3) throw new Error("AUTH_EMAIL_PAYLOAD_INVALID");
  const [nonce, tag, content] = parts;
  if (nonce === undefined || tag === undefined || content === undefined) {
    throw new Error("AUTH_EMAIL_PAYLOAD_INVALID");
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyFromBase64(encodedKey),
      Buffer.from(nonce, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(content, "base64url")),
      decipher.final(),
    ]).toString("utf8");
    const value: unknown = JSON.parse(plaintext);
    if (typeof value !== "object" || value === null) throw new Error("AUTH_EMAIL_PAYLOAD_INVALID");
    const candidate = value as Partial<AuthEmailMessage>;
    if (
      !["EMAIL_VERIFICATION", "PASSWORD_RESET", "ADMIN_INVITATION"].includes(
        candidate.kind ?? "",
      ) ||
      typeof candidate.recipientEmail !== "string" ||
      typeof candidate.secret !== "string" ||
      typeof candidate.expiresAt !== "string"
    ) {
      throw new Error("AUTH_EMAIL_PAYLOAD_INVALID");
    }
    return candidate as AuthEmailMessage;
  } catch {
    throw new Error("AUTH_EMAIL_PAYLOAD_INVALID");
  }
}
