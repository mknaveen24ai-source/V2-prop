import { describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "@propfirm/config/server";
import { loadApiConfig } from "@propfirm/config/server";
import {
  AuthEmailDeliveryError,
  decryptAuthEmail,
  encryptAuthEmail,
  sendAuthEmail,
  type AuthEmailMessage,
} from "@propfirm/shared/auth-email";
import { ConfiguredAuthTokenDelivery } from "./auth-token-delivery.js";

const secret = "token+/with special chars";
const expiresAt = new Date(Date.now() + 60_000).toISOString();
const config: ApiConfig["authEmail"] = {
  provider: "resend",
  from: "security@example.test",
  apiKey: "re_fixture_only",
  traderAppOrigin: "https://trader.example.test",
  adminAppOrigin: "https://admin.example.test",
  requestTimeoutMilliseconds: 5_000,
  encryptionKeyBase64: Buffer.alloc(32, 7).toString("base64"),
};

describe("auth token email delivery", () => {
  it("prepares an encrypted queue entry without contacting a provider", () => {
    vi.stubEnv("APP_ENV", "test");
    vi.stubEnv("DATABASE_URL", "postgresql://localhost/propfirm_v2_test");
    vi.stubEnv("REDIS_URL", "redis://localhost:6380");
    try {
      const adapter = new ConfiguredAuthTokenDelivery();
      const encrypted = adapter.prepare({
        kind: "PASSWORD_RESET",
        recipientEmail: "recipient@example.test",
        secret,
        expiresAt: new Date(expiresAt),
      });
      expect(encrypted).not.toContain(secret);
      expect(decryptAuthEmail(encrypted, loadApiConfig().authEmail.encryptionKeyBase64)).toEqual({
        kind: "PASSWORD_RESET",
        recipientEmail: "recipient@example.test",
        secret,
        expiresAt,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    ["EMAIL_VERIFICATION", "https://trader.example.test/verify-email"],
    ["PASSWORD_RESET", "https://trader.example.test/reset-password"],
    ["ADMIN_INVITATION", "https://admin.example.test/invitation"],
  ] as const)("submits a %s fragment link with an idempotency key", async (kind, expectedUrl) => {
    let request: RequestInit | undefined;
    const provider = vi.fn((_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      request = init;
      return Promise.resolve(
        new Response(JSON.stringify({ id: "email_accepted" }), { status: 200 }),
      );
    });
    const message: AuthEmailMessage = {
      kind,
      recipientEmail: "recipient@example.test",
      secret,
      expiresAt,
    };
    await expect(sendAuthEmail(message, config, "outbox-id-1", provider)).resolves.toBeUndefined();
    expect(provider).toHaveBeenCalledOnce();
    expect(provider.mock.calls[0]?.[0]).toBe("https://api.resend.com/emails");
    expect(request?.method).toBe("POST");
    expect(request?.headers).toMatchObject({
      authorization: "Bearer re_fixture_only",
      "Idempotency-Key": "outbox-id-1",
    });
    const body = request?.body;
    if (typeof body !== "string") throw new Error("Expected a JSON email request body");
    const payload = JSON.parse(body) as {
      to: string[];
      subject: string;
      text: string;
      html: string;
    };
    expect(payload.to).toEqual(["recipient@example.test"]);
    const link = payload.text.match(/https:\/\/\S+/)?.[0];
    expect(link).toBeDefined();
    const parsed = new URL(link!);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(expectedUrl);
    expect(parsed.search).toBe("");
    expect(new URLSearchParams(parsed.hash.slice(1)).get("token")).toBe(secret);
    expect(payload.html.split(`href="${link!}"`)).toHaveLength(3);
    expect(payload.html).toContain(`>${link!}</a>`);
    expect(payload.html).toContain(`This link expires at ${expiresAt}.`);
    expect(payload.text).toContain(`This link expires at ${expiresAt}.`);
    expect(payload.html).toContain(`<title>${payload.subject}</title>`);
    expect(payload.html).not.toContain(secret);
    expect(request?.signal).toBeInstanceOf(AbortSignal);
  });

  it("S-11: sends the existing-account notice as a plain sign-in link with no token", async () => {
    let request: RequestInit | undefined;
    const provider = vi.fn((_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      request = init;
      return Promise.resolve(
        new Response(JSON.stringify({ id: "email_accepted" }), { status: 200 }),
      );
    });
    await expect(
      sendAuthEmail(
        { kind: "ACCOUNT_EXISTS", recipientEmail: "owner@example.test", secret: "", expiresAt },
        config,
        "outbox-id-notice",
        provider,
      ),
    ).resolves.toBeUndefined();
    const body = request?.body;
    if (typeof body !== "string") throw new Error("Expected a JSON email request body");
    const payload = JSON.parse(body) as { to: string[]; text: string };
    expect(payload.to).toEqual(["owner@example.test"]);
    const link = new URL(payload.text.match(/https:\/\/\S+/)?.[0] ?? "");
    expect(link.toString()).toBe("https://trader.example.test/login");
    expect(link.hash).toBe("");
  });

  it("redacts template URL failures without invoking the provider or logging token material", async () => {
    const provider = vi.fn();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(
        sendAuthEmail(
          {
            kind: "PASSWORD_RESET",
            recipientEmail: "recipient@example.test",
            secret,
            expiresAt,
          },
          { ...config, traderAppOrigin: "file:///fixture" },
          "outbox-id",
          provider,
        ),
      ).rejects.toMatchObject({
        code: "AUTH_DELIVERY_UNAVAILABLE",
        message: "Authentication email could not be sent",
      });
      expect(provider).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("encrypts the queued payload and rejects tampering", () => {
    const message: AuthEmailMessage = {
      kind: "PASSWORD_RESET",
      recipientEmail: "recipient@example.test",
      secret,
      expiresAt,
    };
    const encrypted = encryptAuthEmail(message, config.encryptionKeyBase64);
    expect(encrypted).not.toContain(secret);
    expect(encrypted).not.toContain(message.recipientEmail);
    expect(decryptAuthEmail(encrypted, config.encryptionKeyBase64)).toEqual(message);
    // S-10: a truncated GCM tag never authenticates.
    for (const length of [4, 8, 12, 15]) {
      const [nonce, tag, body] = encrypted.split(".") as [string, string, string];
      const truncated = Buffer.from(tag, "base64url").subarray(0, length).toString("base64url");
      expect(() =>
        decryptAuthEmail(`${nonce}.${truncated}.${body}`, config.encryptionKeyBase64),
      ).toThrow("AUTH_EMAIL_PAYLOAD_INVALID");
    }
    const pieces = encrypted.split(".");
    pieces[2] = `${pieces[2]}a`;
    expect(() => decryptAuthEmail(pieces.join("."), config.encryptionKeyBase64)).toThrow(
      "AUTH_EMAIL_PAYLOAD_INVALID",
    );
  });

  it("fails closed when delivery is disabled or the token has expired", async () => {
    const provider = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ id: "accepted" }))));
    const message: AuthEmailMessage = {
      kind: "PASSWORD_RESET",
      recipientEmail: "recipient@example.test",
      secret,
      expiresAt,
    };
    await expect(
      sendAuthEmail(message, { ...config, provider: "disabled" }, "outbox-id", provider),
    ).rejects.toBeInstanceOf(AuthEmailDeliveryError);
    await expect(
      sendAuthEmail(
        { ...message, expiresAt: new Date(0).toISOString() },
        config,
        "outbox-id",
        provider,
      ),
    ).rejects.toBeInstanceOf(AuthEmailDeliveryError);
    expect(provider).not.toHaveBeenCalled();
  });

  it.each([
    () => Promise.reject(new Error(`provider echoed ${secret}`)),
    () => Promise.resolve(new Response(JSON.stringify({ error: secret }), { status: 429 })),
    () => Promise.resolve(new Response(JSON.stringify({ accepted: true }), { status: 200 })),
  ])("does not expose credentials from a failed provider response", async (provider) => {
    const message: AuthEmailMessage = {
      kind: "EMAIL_VERIFICATION",
      recipientEmail: "recipient@example.test",
      secret,
      expiresAt,
    };
    await expect(sendAuthEmail(message, config, "outbox-id", provider)).rejects.toMatchObject({
      code: "AUTH_DELIVERY_UNAVAILABLE",
      message: "Authentication email could not be sent",
    });
  });
});
