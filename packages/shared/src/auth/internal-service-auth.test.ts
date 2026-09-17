import { describe, expect, it } from "vitest";
import {
  internalServiceAuthorization,
  isInternalServiceAuthorized,
} from "./internal-service-auth.js";

describe("internal service authentication", () => {
  it("accepts only the exact bearer credential", () => {
    const secret = "service-secret-that-never-enters-a-browser";

    expect(isInternalServiceAuthorized(internalServiceAuthorization(secret), secret)).toBe(true);
    expect(isInternalServiceAuthorized("Bearer wrong", secret)).toBe(false);
    expect(isInternalServiceAuthorized(undefined, secret)).toBe(false);
    expect(isInternalServiceAuthorized(secret, secret)).toBe(false);
  });
});
