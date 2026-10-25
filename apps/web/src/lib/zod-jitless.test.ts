import { config } from "zod";
import { describe, expect, it } from "vitest";
import "./zod-jitless";

describe("zod jitless mode (CSP)", () => {
  it("is on, so zod never probes eval under the strict script-src", () => {
    expect(config().jitless).toBe(true);
  });
});
