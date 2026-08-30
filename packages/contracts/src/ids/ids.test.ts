import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  ChallengeId,
  ChallengePhaseAttemptId,
  RequestId,
  TradingAccountId,
  UserId,
} from "./index.js";

describe("named contract IDs", () => {
  it("remain string and JSON serialization compatible", () => {
    const requestId = "req_123" as RequestId;

    expect(requestId).toBe("req_123");
    expect(JSON.stringify({ requestId })).toBe('{"requestId":"req_123"}');
  });

  it("do not allow different ID types to be interchanged", () => {
    expectTypeOf<UserId>().toMatchTypeOf<string>();
    expectTypeOf<string>().not.toMatchTypeOf<UserId>();
    expectTypeOf<UserId>().not.toMatchTypeOf<TradingAccountId>();
    expectTypeOf<TradingAccountId>().not.toMatchTypeOf<UserId>();
    expectTypeOf<ChallengeId>().not.toMatchTypeOf<ChallengePhaseAttemptId>();
    expectTypeOf<ChallengePhaseAttemptId>().not.toMatchTypeOf<ChallengeId>();
    expectTypeOf<ChallengeId>().not.toMatchTypeOf<TradingAccountId>();
  });
});
