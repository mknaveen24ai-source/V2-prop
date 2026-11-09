import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PaymentProviderError } from "../payment-provider.js";
import {
  NOWPAYMENTS_IPN_SIGNATURE_PROFILES,
  NowPaymentsIpnUnusableError,
  verifyNowPaymentsIpn,
  type NowPaymentsIpnSignatureProfile,
} from "./nowpayments-ipn.js";

const SECRET = "synthetic-ipn-secret-0000000000000000";
const fixture = readFileSync(new URL("./fixtures/synthetic-ipn.body.txt", import.meta.url));
const fixtureText = fixture.toString("utf8").trim();

/** Independent reference serializers (mirroring the integration guide, not the module under test). */
function sortObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObject);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortObject((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

function sign(profile: NowPaymentsIpnSignatureProfile, text: string, secret = SECRET): string {
  let canonical: string;
  if (profile === "SORTED_RECURSIVE_JS_NUMBERS") {
    canonical = JSON.stringify(sortObject(JSON.parse(text)));
  } else if (profile === "SORTED_TOP_LEVEL_JS_NUMBERS") {
    const params = JSON.parse(text) as Record<string, unknown>;
    canonical = JSON.stringify(params, Object.keys(params).sort());
  } else {
    // Raw tokens: the fixture's trailing-zero tokens are emitted exactly as received.
    canonical = rawTokenCanonical(text);
  }
  return createHmac("sha512", secret).update(canonical).digest("hex");
}

/** Hand-built canonical form of the synthetic fixture with number tokens kept as received. */
function rawTokenCanonical(text: string): string {
  expect(text).toBe(fixtureText);
  return (
    '{"actually_paid":0.00012345,"created_at":"2026-01-01T00:00:00.000Z",' +
    '"fee":{"depositFee":0.00010000,"serviceFee":0,"withdrawalFee":0,"z_currency":"btc"},' +
    '"invoice_id":4522625843,"order_description":"Café ✓ a/b","order_id":"pay_synthetic_01",' +
    '"outcome_amount":0.00012,"outcome_currency":"btc","parent_payment_id":null,' +
    '"pay_address":"synthetic-address-0001","pay_amount":0.00012345,"pay_currency":"btc",' +
    '"payment_id":5077125051,"payment_status":"finished","price_amount":9.00,' +
    '"price_currency":"usd","purchase_id":"5837122679","tags":[{"a":1.50,"b":2}],' +
    '"updated_at":"2026-01-01T00:05:00.000Z"}'
  );
}

function errorOf(action: () => unknown): PaymentProviderError {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof PaymentProviderError) return error;
    throw error;
  }
  throw new Error("expected PaymentProviderError");
}

const signCanonical = (canonical: string): string =>
  createHmac("sha512", SECRET).update(canonical).digest("hex");

const body = Buffer.from(fixtureText);

describe("NP-A2 IPN signature verification", () => {
  it("produces distinct canonical signatures per profile for the synthetic fixture", () => {
    const signatures = NOWPAYMENTS_IPN_SIGNATURE_PROFILES.map((profile) =>
      sign(profile, fixtureText),
    );
    expect(new Set(signatures).size).toBe(3);
  });

  it.each(NOWPAYMENTS_IPN_SIGNATURE_PROFILES)(
    "accepts a body signed with %s when no profile is pinned and reports the profile",
    (profile) => {
      const event = verifyNowPaymentsIpn(body, sign(profile, fixtureText), { secret: SECRET });
      expect(event.signatureProfile).toBe(profile);
      expect(event.transactionId).toBe("5077125051");
      expect(event.providerInvoiceId).toBe("4522625843");
      expect(event.orderId).toBe("pay_synthetic_01");
      expect(event.status).toBe("finished");
    },
  );

  it.each(NOWPAYMENTS_IPN_SIGNATURE_PROFILES)(
    "accepts %s signature when exactly that profile is pinned",
    (profile) => {
      const event = verifyNowPaymentsIpn(body, sign(profile, fixtureText), {
        secret: SECRET,
        signatureProfile: profile,
      });
      expect(event.signatureProfile).toBe(profile);
    },
  );

  it("restricts verification to the pinned profile only", () => {
    const recursive = sign("SORTED_RECURSIVE_JS_NUMBERS", fixtureText);
    for (const pinned of NOWPAYMENTS_IPN_SIGNATURE_PROFILES) {
      if (pinned === "SORTED_RECURSIVE_JS_NUMBERS") continue;
      const error = errorOf(() =>
        verifyNowPaymentsIpn(body, recursive, { secret: SECRET, signatureProfile: pinned }),
      );
      expect(error.code).toBe("PAYMENT_CALLBACK_INVALID");
    }
  });

  it("rejects a tampered body under every profile, pinned or not", () => {
    const tampered = Buffer.from(
      fixtureText.replace('"payment_status":"finished"', '"payment_status":"waiting"'),
    );
    expect(tampered.equals(body)).toBe(false);
    for (const profile of NOWPAYMENTS_IPN_SIGNATURE_PROFILES) {
      const signature = sign(profile, fixtureText);
      expect(
        errorOf(() => verifyNowPaymentsIpn(tampered, signature, { secret: SECRET })).code,
      ).toBe("PAYMENT_CALLBACK_INVALID");
      for (const pinned of NOWPAYMENTS_IPN_SIGNATURE_PROFILES) {
        expect(
          errorOf(() =>
            verifyNowPaymentsIpn(tampered, signature, { secret: SECRET, signatureProfile: pinned }),
          ).code,
        ).toBe("PAYMENT_CALLBACK_INVALID");
      }
    }
  });

  it("rejects a wrong secret and a signature of the right form but wrong value", () => {
    const signature = sign(
      "SORTED_RECURSIVE_JS_NUMBERS",
      fixtureText,
      "another-secret-000000000000000000",
    );
    expect(errorOf(() => verifyNowPaymentsIpn(body, signature, { secret: SECRET })).code).toBe(
      "PAYMENT_CALLBACK_INVALID",
    );
    expect(
      errorOf(() => verifyNowPaymentsIpn(body, "0".repeat(128), { secret: SECRET })).code,
    ).toBe("PAYMENT_CALLBACK_INVALID");
  });

  it("validates the signature header strictly", () => {
    const good = sign("SORTED_RECURSIVE_JS_NUMBERS", fixtureText);
    const attempt = (header: string | readonly string[] | undefined): string =>
      errorOf(() => verifyNowPaymentsIpn(body, header, { secret: SECRET })).code;
    expect(attempt(undefined)).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt([good, good])).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt([good])).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt(good.slice(0, 127))).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt(`${good}0`)).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt(`${good.slice(0, 127)}g`)).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt(` ${good}`)).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt("")).toBe("PAYMENT_CALLBACK_INVALID");
    expect(attempt(`${good},${good}`)).toBe("PAYMENT_CALLBACK_INVALID");
    // Hex case is irrelevant to the digest.
    expect(
      verifyNowPaymentsIpn(body, good.toUpperCase(), { secret: SECRET }).signatureProfile,
    ).toBe("SORTED_RECURSIVE_JS_NUMBERS");
  });

  it("rejects structurally invalid bodies before and after signature checks", () => {
    const signed = (text: string, raw = Buffer.from(text)): string =>
      errorOf(() =>
        verifyNowPaymentsIpn(raw, sign("SORTED_RECURSIVE_RAW_TOKENS", fixtureText), {
          secret: SECRET,
        }),
      ).code;
    expect(signed("")).toBe("PAYMENT_CALLBACK_INVALID");
    expect(signed("[]")).toBe("PAYMENT_CALLBACK_INVALID");
    expect(signed('{"a":1,"a":2}')).toBe("PAYMENT_CALLBACK_INVALID");
    expect(signed("not json")).toBe("PAYMENT_CALLBACK_INVALID");
    expect(signed("", Buffer.from([0xff, 0xfe, 0x7b, 0x7d]))).toBe("PAYMENT_CALLBACK_INVALID");
    expect(
      errorOf(() =>
        verifyNowPaymentsIpn(body, sign("SORTED_RECURSIVE_JS_NUMBERS", fixtureText), {
          secret: SECRET,
          maxBodyBytes: 16,
        }),
      ).code,
    ).toBe("PAYMENT_CALLBACK_INVALID");
  });

  it("requires identity and status in an authenticated body, as unusable claims not a bad signature", () => {
    const text = '{"payment_status":"finished"}';
    const signature = sign("SORTED_RECURSIVE_JS_NUMBERS", text);
    const error = errorOf(() =>
      verifyNowPaymentsIpn(Buffer.from(text), signature, { secret: SECRET }),
    );
    expect(error).toBeInstanceOf(NowPaymentsIpnUnusableError);
    expect(error.code).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
    // No payment id can be read, so there is no trigger to store.
    expect((error as NowPaymentsIpnUnusableError).trigger).toBeNull();
  });

  it("keeps the authenticated payment id of an unusable body as the only trigger (M1)", () => {
    const text = '{"payment_id":5077125051,"payment_status":123}';
    const raw = Buffer.from(text);
    const error = errorOf(() =>
      verifyNowPaymentsIpn(raw, sign("SORTED_RECURSIVE_JS_NUMBERS", text), { secret: SECRET }),
    ) as NowPaymentsIpnUnusableError;
    expect(error).toBeInstanceOf(NowPaymentsIpnUnusableError);
    expect(error.reason).toBe("CLAIMS_SCHEMA_INVALID");
    expect(error.trigger).toEqual({
      providerPaymentId: "5077125051",
      signatureProfile: "SORTED_RECURSIVE_JS_NUMBERS",
      fingerprint: createHash("sha256").update(raw).digest("hex"),
    });
    // A wrong signature stays a signature failure with no trigger.
    const bad = errorOf(() => verifyNowPaymentsIpn(raw, "0".repeat(128), { secret: SECRET }));
    expect(bad).not.toBeInstanceOf(NowPaymentsIpnUnusableError);
    expect(bad.code).toBe("PAYMENT_CALLBACK_INVALID");
  });

  it("keeps exact tokens and string identities in the normalized event", () => {
    const event = verifyNowPaymentsIpn(body, sign("SORTED_RECURSIVE_JS_NUMBERS", fixtureText), {
      secret: SECRET,
    });
    expect(event.amount).toBe("9");
    expect(event.currency).toBe("usd");
    expect(event.cryptoAmount).toBe("0.00012345");
    expect(event.receivedAmount).toBe("0.00012345");
    expect(event.claims?.outcomeAmount).toBe("0.00012");
    expect(event.parentId).toBeNull();
    expect(event.fingerprint).toBe(createHash("sha256").update(body).digest("hex"));
    expect(Object.isFrozen(event)).toBe(true);
  });

  it("keeps a 16-digit integer identifier exact above the safe-integer range", () => {
    const text = '{"payment_id":9007199254740993,"payment_status":"waiting"}';
    const event = verifyNowPaymentsIpn(Buffer.from(text), signCanonical(text), {
      secret: SECRET,
    });
    expect(event.transactionId).toBe("9007199254740993");
  });

  it("gives the same financial identity to reserialized duplicates but not the same fingerprint", () => {
    const reordered = Buffer.from(
      JSON.stringify(
        Object.fromEntries(
          Object.entries(JSON.parse(fixtureText) as Record<string, unknown>).reverse(),
        ),
        null,
        1,
      ),
    );
    const first = verifyNowPaymentsIpn(body, sign("SORTED_RECURSIVE_JS_NUMBERS", fixtureText), {
      secret: SECRET,
    });
    const second = verifyNowPaymentsIpn(
      reordered,
      sign("SORTED_RECURSIVE_JS_NUMBERS", reordered.toString("utf8")),
      { secret: SECRET },
    );
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(second.financialIdentity).toBe(first.financialIdentity);
    expect(first.financialIdentityInputs).toContain("0.00012345");
  });

  it("refuses unsupported precision on an authentic body with an explicit code", () => {
    const text = '{"pay_amount":0.0000000000000000001,"payment_id":1,"payment_status":"waiting"}';
    const error = errorOf(() =>
      verifyNowPaymentsIpn(Buffer.from(text), signCanonical(text), {
        secret: SECRET,
      }),
    );
    expect(error.code).toBe("PAYMENT_PROVIDER_PRECISION_UNSUPPORTED");
    expect(error).toBeInstanceOf(NowPaymentsIpnUnusableError);
    expect((error as NowPaymentsIpnUnusableError).trigger?.providerPaymentId).toBe("1");
  });
});
