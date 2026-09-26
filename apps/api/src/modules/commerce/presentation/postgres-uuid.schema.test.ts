import { describe, expect, it } from "vitest";
import { postgresUuidSchema } from "./postgres-uuid.schema.js";

describe("postgresUuidSchema", () => {
  it("accepts deterministic catalog UUIDs and ordinary RFC UUIDs", () => {
    expect(postgresUuidSchema.safeParse("dc384f27-eae2-097e-4333-df92014cd576").success).toBe(true);
    expect(postgresUuidSchema.safeParse("018f47a4-7f2c-7b10-9f3b-62bba1aa0001").success).toBe(true);
  });

  it("rejects malformed identifiers", () => {
    expect(postgresUuidSchema.safeParse("../../challenge-products").success).toBe(false);
  });
});
