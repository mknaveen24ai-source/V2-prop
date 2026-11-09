import { HttpException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { publicException } from "../../platform/http/api-error.filter.js";
import { AffiliateDiscountError } from "./affiliate-discount-service.js";
import {
  errorCodeOf,
  isPublicCode,
  publicDomainCode,
  toHttpError,
} from "./affiliate-http-errors.js";
import { AffiliateOverrideError } from "./affiliate-override-service.js";
import { AffiliateWithdrawalError } from "./affiliate-withdrawal-service.js";

function through(error: unknown) {
  return publicException(toHttpError(error));
}

describe("affiliate HTTP error translation", () => {
  it("prefixes a domain code the filter would otherwise hide as INTERNAL_ERROR", () => {
    expect(isPublicCode("DISCOUNT_VERSION_CONFLICT")).toBe(false);
    expect(publicDomainCode("DISCOUNT_VERSION_CONFLICT", "AFFILIATE")).toBe(
      "AFFILIATE_DISCOUNT_VERSION_CONFLICT",
    );
    expect(publicDomainCode("WEEKS_NOT_OFFERED", "BILLING")).toBe("BILLING_WEEKS_NOT_OFFERED");
    // Already public codes are kept.
    expect(publicDomainCode("IDEMPOTENCY_CONFLICT", "AFFILIATE")).toBe("IDEMPOTENCY_CONFLICT");
    expect(publicDomainCode("AFFILIATE_CODE_INVALID", "AFFILIATE")).toBe("AFFILIATE_CODE_INVALID");
    expect(publicDomainCode("ACCOUNT_TERMINAL", "BILLING")).toBe("ACCOUNT_TERMINAL");
  });

  it("maps statuses: conflict, input, not found, state and configuration", () => {
    expect(through(new AffiliateDiscountError("DISCOUNT_VERSION_CONFLICT"))).toMatchObject({
      status: 409,
      code: "AFFILIATE_DISCOUNT_VERSION_CONFLICT",
    });
    expect(through(new AffiliateOverrideError("OVERRIDE_RATE_INVALID"))).toMatchObject({
      status: 400,
      code: "AFFILIATE_OVERRIDE_RATE_INVALID",
    });
    expect(through(new AffiliateOverrideError("OVERRIDE_CODE_NOT_FOUND"))).toMatchObject({
      status: 404,
    });
    expect(through(new AffiliateWithdrawalError("WITHDRAWAL_STATE_INVALID"))).toMatchObject({
      status: 409,
    });
    expect(through(new AffiliateWithdrawalError("WITHDRAWAL_BELOW_MINIMUM"))).toMatchObject({
      status: 400,
    });
    // An ACTIVE-but-invalid configuration is a conflict, not malformed input.
    const configInvalid = Object.assign(new Error("DISCOUNT_CONFIG_INVALID"), {
      name: "AffiliateDiscountError",
      code: "DISCOUNT_CONFIG_INVALID",
    });
    expect(through(configInvalid)).toMatchObject({ status: 409 });
  });

  it("carries the names of missing draft fields as details", () => {
    const mapped = through(
      new AffiliateDiscountError("DISCOUNT_DRAFT_INCOMPLETE", undefined, ["value", "capKind"]),
    );
    expect(mapped).toMatchObject({
      status: 409,
      code: "AFFILIATE_DISCOUNT_DRAFT_INCOMPLETE",
      details: { missing: ["value", "capKind"] },
    });
  });

  it("never exposes foreign errors: only the listed domain errors are translated", () => {
    const foreign = Object.assign(new Error("boom"), { code: "SOMETHING_ELSE" });
    expect(toHttpError(foreign)).toBe(foreign);
    expect(publicException(foreign)).toMatchObject({ status: 500, code: "INTERNAL_ERROR" });
    const http = new HttpException({ code: "AFFILIATE_X", message: "m" }, 418);
    expect(toHttpError(http)).toBe(http);
    expect(toHttpError("text")).toBe("text");
  });

  it("derives the audit error code without a message", () => {
    expect(errorCodeOf(new AffiliateDiscountError("DISCOUNT_NOT_FOUND"))).toBe(
      "DISCOUNT_NOT_FOUND",
    );
    expect(errorCodeOf(new Error("ADMIN_REAUTH_PROOF_REQUIRED"))).toBe(
      "ADMIN_REAUTH_PROOF_REQUIRED",
    );
    expect(errorCodeOf(new Error("free text with secrets"))).toBe("UNEXPECTED_ERROR");
  });
});
