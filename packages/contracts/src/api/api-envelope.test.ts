import { describe, expect, expectTypeOf, it } from "vitest";
import type { RequestId } from "../ids/index.js";
import type { ApiCollection, ApiSuccess, JsonValue } from "./index.js";

describe("API envelopes", () => {
  it("preserves generic success data in a JSON-safe shape", () => {
    const response: ApiSuccess<{ readonly active: boolean; readonly id: string }> = {
      data: { active: true, id: "resource-1" },
      meta: { requestId: "req_123" as RequestId },
    };

    expect(response.data.active).toBe(true);
    expectTypeOf(response.data).toMatchTypeOf<JsonValue>();
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it("represents canonical collection pagination metadata", () => {
    const response: ApiCollection<string> = {
      data: ["resource-1"],
      meta: {
        hasMore: true,
        nextCursor: "opaque-cursor",
        requestId: "req_123" as RequestId,
      },
    };

    expect(response.meta).toEqual({
      hasMore: true,
      nextCursor: "opaque-cursor",
      requestId: "req_123",
    });
  });
});
