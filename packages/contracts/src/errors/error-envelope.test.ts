import { describe, expect, expectTypeOf, it } from "vitest";
import { publicErrorEnvelopeSchema } from "./index.js";
import type { PublicErrorEnvelope } from "./index.js";

const VALID_ENVELOPE: unknown = {
  error: {
    code: "PAYOUT_NOT_ELIGIBLE",
    message: "Payout is not currently eligible.",
  },
  meta: {
    requestId: "req_123",
  },
};

describe("public error envelope", () => {
  it("validates unknown input before typed use", () => {
    const envelope = publicErrorEnvelopeSchema.parse(VALID_ENVELOPE);

    expectTypeOf(envelope).toEqualTypeOf<PublicErrorEnvelope>();
    expect(envelope.error.code).toBe("PAYOUT_NOT_ELIGIBLE");
    expect(envelope.meta.requestId).toBe("req_123");
  });

  it("rejects a missing required error code", () => {
    const result = publicErrorEnvelopeSchema.safeParse({
      error: { message: "Safe message" },
      meta: { requestId: "req_123" },
    });

    expect(result.success).toBe(false);
  });

  it.each(["payout_not_eligible", "PAYOUT-NOT-ELIGIBLE", "_PAYOUT", "PAYOUT__ERROR"])(
    "rejects malformed error code %j",
    (code) => {
      const result = publicErrorEnvelopeSchema.safeParse({
        error: { code, message: "Safe message" },
        meta: { requestId: "req_123" },
      });

      expect(result.success).toBe(false);
    },
  );

  it("rejects a missing request ID", () => {
    const result = publicErrorEnvelopeSchema.safeParse({
      error: { code: "VALIDATION_ERROR", message: "Request validation failed." },
      meta: {},
    });

    expect(result.success).toBe(false);
  });

  it("accepts optional JSON-safe details and correlation ID", () => {
    const result = publicErrorEnvelopeSchema.safeParse({
      error: {
        code: "OPEN_POSITION_LIMIT_REACHED",
        message: "Open-position limit reached.",
        details: {
          fields: [{ field: "volume", valid: false }],
          limit: 10,
        },
      },
      meta: { correlationId: "cor_123", requestId: "req_123" },
    });

    expect(result.success).toBe(true);
  });

  it("rejects internal fields outside the public contract", () => {
    const result = publicErrorEnvelopeSchema.safeParse({
      error: {
        code: "SYSTEM_ERROR",
        message: "Safe message",
        stack: "internal stack",
      },
      meta: { requestId: "req_123" },
    });

    expect(result.success).toBe(false);
  });
});
