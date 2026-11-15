import {
  NOWPAYMENTS_IPN_SIGNATURE_PROFILES,
  computeIpnSignature,
  verifyNowPaymentsIpn,
  type NowPaymentsIpnSignatureProfile,
  type PaymentProvider,
} from "@propfirm/providers";
import type { HttpException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ReceivePaymentIpnUseCase } from "../application/receive-payment-ipn.js";
import type { InsertInboxInput, PaymentPersistencePort } from "../application/payment-ports.js";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { NowPaymentsIpnController } from "./nowpayments-ipn.controller.js";

const SECRET = "synthetic-ipn-secret-for-controller-tests-0123456789";
const NOW = new Date("2026-11-09T10:00:00.000Z");

// Nested keys out of order and a raw `1.50` token make every canonicalization profile produce a
// different string, so a signature proves exactly which profile signed.
const BODY = `{"payment_status":"finished","payment_id":5077125051,"order_id":"0a4f2c1e-8d54-4f35-9a53-0c1d6a7a3b11","price_amount":9.00,"price_currency":"usd","pay_amount":0.00012345,"actually_paid":0.00012345,"pay_currency":"btc","invoice_id":4522625843,"updated_at":"2026-01-01T00:05:00.000Z","fee":{"z_currency":"btc","depositFee":0.00010000},"tags":[{"b":2,"a":1.50}]}`;

function setup(
  options: {
    pinned?: NowPaymentsIpnSignatureProfile;
    insert?: () => Promise<{ id: string; inserted: boolean }>;
    rateEval?: () => Promise<unknown>;
    /** Cold process: the Redis client is not open until `clients.connect()` runs. */
    cold?: boolean;
    connect?: () => Promise<void>;
  } = {},
) {
  const inserts: InsertInboxInput[] = [];
  const invalid = vi.fn(() => Promise.resolve());
  const unparseable = vi.fn<PaymentPersistencePort["recordUnparseableIpn"]>(() =>
    Promise.resolve(),
  );
  const persistence = {
    insertInboxRow: vi.fn(async (input: InsertInboxInput) => {
      inserts.push(input);
      return options.insert === undefined ? { id: "inbox-1", inserted: true } : options.insert();
    }),
    recordInvalidSignature: invalid,
    recordUnparseableIpn: unparseable,
  } as unknown as PaymentPersistencePort;
  const provider = {
    id: "NOWPAYMENTS",
    verifyCallback: (raw: Buffer, signature: string | readonly string[] | undefined) =>
      verifyNowPaymentsIpn(raw, signature, {
        secret: SECRET,
        ...(options.pinned === undefined ? {} : { signatureProfile: options.pinned }),
      }),
  } as unknown as PaymentProvider;
  const receiver = new ReceivePaymentIpnUseCase(persistence, provider, { now: () => NOW }, 65_536);
  let open = options.cold !== true;
  const rateEval = options.rateEval ?? (() => Promise.resolve([1, 60]));
  // Like node-redis, a command on a client that is not open fails instead of running.
  const evalMock = vi.fn(() =>
    open ? rateEval() : Promise.reject(new Error("The client is closed")),
  );
  const connect = vi.fn(
    options.connect ??
      (() => {
        open = true;
        return Promise.resolve();
      }),
  );
  const clients = {
    redis: {
      get isOpen() {
        return open;
      },
      eval: evalMock,
    },
    connect,
  } as unknown as RuntimeClients;
  const controller = new NowPaymentsIpnController(receiver, clients);
  return { controller, inserts, invalid, unparseable, persistence, connect, evalMock };
}

interface FakeRequest {
  rawBody?: Buffer | undefined;
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  rawHeaders?: string[];
}

function request(
  body: string,
  signature: string | string[] | undefined,
  overrides: Partial<FakeRequest> = {},
): FakeRequest {
  const signatures =
    signature === undefined ? [] : Array.isArray(signature) ? signature : [signature];
  return {
    rawBody: Buffer.from(body),
    ip: "203.0.113.9",
    headers: {
      "content-type": "application/json",
      ...(signatures.length === 1 ? { "x-nowpayments-sig": signatures[0] } : {}),
      "user-agent": "NOWPayments",
    },
    rawHeaders: signatures.flatMap((value) => ["x-nowpayments-sig", value]),
    ...overrides,
  };
}

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  try {
    await promise;
  } catch (error: unknown) {
    const exception = error as HttpException;
    const response = exception.getResponse() as { code: string };
    return { status: exception.getStatus(), code: response.code };
  }
  throw new Error("EXPECTED_REFUSAL");
}

describe("NowPaymentsIpnController (NP-R1 signature profiles, NP-A2 route side)", () => {
  it("accepts a body signed under each known profile and records the matched profile", async () => {
    for (const profile of NOWPAYMENTS_IPN_SIGNATURE_PROFILES) {
      const { controller, inserts } = setup();
      const signature = computeIpnSignature(SECRET, profile, BODY);
      await expect(controller.receive(request(BODY, signature) as never)).resolves.toEqual({
        received: true,
      });
      expect(inserts).toHaveLength(1);
      expect(inserts[0]).toMatchObject({
        provider: "NOWPAYMENTS",
        signatureProfile: profile,
        providerPaymentId: "5077125051",
        providerOrderId: "0a4f2c1e-8d54-4f35-9a53-0c1d6a7a3b11",
        providerStatus: "finished",
        bodyBytes: Buffer.byteLength(BODY),
      });
    }
  });

  it("stores exact claim tokens and never the raw body or the signature", async () => {
    const { controller, inserts } = setup();
    await controller.receive(
      request(BODY, computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY)) as never,
    );
    const stored = JSON.stringify(inserts[0]);
    expect(inserts[0]?.evidence).toMatchObject({
      priceAmount: "9",
      payAmount: "0.00012345",
      actuallyPaid: "0.00012345",
    });
    expect(stored).not.toContain("tags");
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toMatch(/[0-9a-f]{128}/);
    expect(inserts[0]?.rawBodySha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects a tampered body under every profile with 401 and one security event", async () => {
    for (const profile of NOWPAYMENTS_IPN_SIGNATURE_PROFILES) {
      const { controller, inserts, invalid } = setup();
      const signature = computeIpnSignature(SECRET, profile, BODY);
      const tampered = BODY.replace('"payment_id":5077125051', '"payment_id":5077125052');
      const outcome = await refusal(controller.receive(request(tampered, signature) as never));
      expect(outcome).toEqual({ status: 401, code: "PAYMENT_CALLBACK_SIGNATURE_INVALID" });
      expect(inserts).toHaveLength(0);
      expect(invalid).toHaveBeenCalledOnce();
    }
  });

  it("restricts verification to the pinned profile when one is configured", async () => {
    const pinned = setup({ pinned: "SORTED_RECURSIVE_RAW_TOKENS" });
    const matching = computeIpnSignature(SECRET, "SORTED_RECURSIVE_RAW_TOKENS", BODY);
    await expect(pinned.controller.receive(request(BODY, matching) as never)).resolves.toEqual({
      received: true,
    });
    expect(pinned.inserts[0]?.signatureProfile).toBe("SORTED_RECURSIVE_RAW_TOKENS");
    for (const other of NOWPAYMENTS_IPN_SIGNATURE_PROFILES.filter(
      (profile) => profile !== "SORTED_RECURSIVE_RAW_TOKENS",
    )) {
      const { controller, inserts } = setup({ pinned: "SORTED_RECURSIVE_RAW_TOKENS" });
      const outcome = await refusal(
        controller.receive(request(BODY, computeIpnSignature(SECRET, other, BODY)) as never),
      );
      expect(outcome.status).toBe(401);
      expect(inserts).toHaveLength(0);
    }
  });

  it("refuses a missing, malformed or repeated signature without database work", async () => {
    const valid = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY);
    const missing = setup();
    expect(
      (await refusal(missing.controller.receive(request(BODY, undefined) as never))).status,
    ).toBe(401);
    const malformed = setup();
    expect(
      (await refusal(malformed.controller.receive(request(BODY, "abc") as never))).status,
    ).toBe(401);
    const repeated = setup();
    const outcome = await refusal(
      repeated.controller.receive(request(BODY, [valid, valid]) as never),
    );
    expect(outcome).toEqual({ status: 400, code: "PAYMENT_CALLBACK_SIGNATURE_HEADER" });
    expect(repeated.inserts).toHaveLength(0);
    expect(repeated.invalid).not.toHaveBeenCalled();
    expect(missing.inserts).toHaveLength(0);
    expect(malformed.inserts).toHaveLength(0);
  });

  it("refuses an oversized body by declared length and by actual bytes with 413 before parsing", async () => {
    const valid = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY);
    const declared = setup();
    const byHeader = await refusal(
      declared.controller.receive(
        request(BODY, valid, {
          headers: {
            "content-type": "application/json",
            "content-length": "70000",
            "x-nowpayments-sig": valid,
          },
        }) as never,
      ),
    );
    expect(byHeader).toEqual({ status: 413, code: "PAYMENT_CALLBACK_TOO_LARGE" });
    const actual = setup();
    const big = JSON.stringify({
      payment_id: 1,
      payment_status: "finished",
      pad: "x".repeat(65_600),
    });
    const byBytes = await refusal(actual.controller.receive(request(big, valid) as never));
    expect(byBytes).toEqual({ status: 413, code: "PAYMENT_CALLBACK_TOO_LARGE" });
    expect(declared.inserts).toHaveLength(0);
    expect(actual.inserts).toHaveLength(0);
  });

  it("refuses a wrong content type and a missing raw body with 400", async () => {
    const valid = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY);
    const type = setup();
    expect(
      await refusal(
        type.controller.receive(
          request(BODY, valid, {
            headers: { "content-type": "text/plain", "x-nowpayments-sig": valid },
          }) as never,
        ),
      ),
    ).toEqual({ status: 400, code: "PAYMENT_CALLBACK_CONTENT_TYPE" });
    const raw = setup();
    expect(
      await refusal(raw.controller.receive(request(BODY, valid, { rawBody: undefined }) as never)),
    ).toEqual({ status: 400, code: "PAYMENT_CALLBACK_RAW_BODY_REQUIRED" });
  });

  it("answers 503 when the durable insert fails so the provider retries, and 200 on a replay", async () => {
    const valid = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY);
    const failing = setup({ insert: () => Promise.reject(new Error("connection reset")) });
    expect(await refusal(failing.controller.receive(request(BODY, valid) as never))).toEqual({
      status: 503,
      code: "PAYMENT_CALLBACK_UNAVAILABLE",
    });
    const replay = setup({ insert: () => Promise.resolve({ id: "inbox-1", inserted: false }) });
    await expect(replay.controller.receive(request(BODY, valid) as never)).resolves.toEqual({
      received: true,
    });
  });

  it("NP-FIX M1: stores a trigger and answers 200 for a signed body whose claims are unusable", async () => {
    const text =
      '{"payment_id":5077125051,"payment_status":"waiting","pay_amount":0.0000000000000000001}';
    const { controller, inserts, invalid, unparseable } = setup();
    const signature = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", text);
    await expect(controller.receive(request(text, signature) as never)).resolves.toEqual({
      received: true,
    });
    expect(invalid).not.toHaveBeenCalled();
    expect(unparseable).toHaveBeenCalledWith(
      expect.objectContaining({
        providerPaymentId: "5077125051",
        reason: "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
      }),
    );
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      provider: "NOWPAYMENTS",
      signatureProfile: "SORTED_RECURSIVE_JS_NUMBERS",
      providerPaymentId: "5077125051",
      providerOrderId: null,
      providerStatus: null,
      evidence: { unusableClaims: true, reason: "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED" },
    });
    const stored = JSON.stringify(inserts[0]);
    expect(stored).not.toContain(SECRET);
    expect(inserts[0]?.rawBodySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(inserts[0]?.financialIdentity).toMatch(/^[0-9a-f]{64}$/);
    // A replay of the same bytes is the normal 200 path (the durable row already exists).
  });

  it("NP-FIX M1: a signed body without a readable payment id is a 400 event, never a 401 signature failure", async () => {
    const text = '{"payment_status":"waiting"}';
    const { controller, inserts, invalid, unparseable } = setup();
    const signature = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", text);
    expect(await refusal(controller.receive(request(text, signature) as never))).toEqual({
      status: 400,
      code: "PAYMENT_CALLBACK_REJECTED",
    });
    expect(invalid).not.toHaveBeenCalled();
    expect(unparseable).toHaveBeenCalledWith(
      expect.objectContaining({ providerPaymentId: null, reason: "CLAIMS_SCHEMA_INVALID" }),
    );
    expect(inserts).toHaveLength(0);
  });

  it("applies the rate limit before verification", async () => {
    const limited = setup({ rateEval: () => Promise.resolve([301, 10]) });
    const valid = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY);
    await expect(limited.controller.receive(request(BODY, valid) as never)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(limited.inserts).toHaveLength(0);
  });

  it("R-06: accepts the first callback on a cold process by connecting Redis before the rate limit", async () => {
    const cold = setup({ cold: true });
    const valid = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY);
    await expect(cold.controller.receive(request(BODY, valid) as never)).resolves.toEqual({
      received: true,
    });
    expect(cold.inserts).toHaveLength(1);
    expect(cold.connect).toHaveBeenCalledOnce();
    expect(cold.evalMock).toHaveBeenCalledOnce();
    expect(cold.connect.mock.invocationCallOrder[0]).toBeLessThan(
      cold.evalMock.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("R-06: stays fail closed when Redis cannot be connected: nothing is stored and no 200 is sent", async () => {
    const down = setup({
      cold: true,
      connect: () =>
        Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })),
    });
    const valid = computeIpnSignature(SECRET, "SORTED_RECURSIVE_JS_NUMBERS", BODY);
    await expect(down.controller.receive(request(BODY, valid) as never)).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
    expect(down.evalMock).not.toHaveBeenCalled();
    expect(down.inserts).toHaveLength(0);
  });
});
