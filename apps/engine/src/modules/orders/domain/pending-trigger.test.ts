import { describe, expect, it } from "vitest";
import {
  hasPendingOrderCrossedTrigger,
  isPendingOrderTriggered,
  PendingTriggerValidationError,
  type PendingTriggerInput,
} from "./pending-trigger.js";

const currentQuote = { bid: "100", ask: "101" };

function trigger(input: Partial<PendingTriggerInput>): PendingTriggerInput {
  return {
    orderType: "LIMIT",
    side: "BUY",
    requestedPrice: "101",
    currentQuote,
    ...input,
  };
}

describe("pending order triggers", () => {
  it.each([
    ["BUY LIMIT", trigger({ orderType: "LIMIT", side: "BUY", requestedPrice: "101" })],
    ["SELL LIMIT", trigger({ orderType: "LIMIT", side: "SELL", requestedPrice: "100" })],
    ["BUY STOP", trigger({ orderType: "STOP", side: "BUY", requestedPrice: "101" })],
    ["SELL STOP", trigger({ orderType: "STOP", side: "SELL", requestedPrice: "100" })],
  ])("triggers %s at the exact threshold", (_label, input) => {
    expect(isPendingOrderTriggered(input)).toBe(true);
  });

  it.each([
    [
      "BUY LIMIT",
      trigger({
        currentQuote: { bid: "102", ask: "103" },
        requestedPrice: "101",
        previousQuote: { bid: "103", ask: "104" },
      }),
      trigger({
        currentQuote: { bid: "100", ask: "101" },
        requestedPrice: "101",
        previousQuote: { bid: "102", ask: "103" },
      }),
    ],
    [
      "SELL LIMIT",
      trigger({
        orderType: "LIMIT",
        side: "SELL",
        currentQuote: { bid: "99", ask: "100" },
        requestedPrice: "100",
        previousQuote: { bid: "98", ask: "99" },
      }),
      trigger({
        orderType: "LIMIT",
        side: "SELL",
        currentQuote: { bid: "100", ask: "101" },
        requestedPrice: "100",
        previousQuote: { bid: "99", ask: "100" },
      }),
    ],
    [
      "BUY STOP",
      trigger({
        orderType: "STOP",
        currentQuote: { bid: "99", ask: "100" },
        requestedPrice: "101",
        previousQuote: { bid: "98", ask: "99" },
      }),
      trigger({
        orderType: "STOP",
        currentQuote: { bid: "100", ask: "101" },
        requestedPrice: "101",
        previousQuote: { bid: "99", ask: "100" },
      }),
    ],
    [
      "SELL STOP",
      trigger({
        orderType: "STOP",
        side: "SELL",
        currentQuote: { bid: "101", ask: "102" },
        requestedPrice: "100",
        previousQuote: { bid: "102", ask: "103" },
      }),
      trigger({
        orderType: "STOP",
        side: "SELL",
        currentQuote: { bid: "100", ask: "101" },
        requestedPrice: "100",
        previousQuote: { bid: "101", ask: "102" },
      }),
    ],
  ] as const)(
    "detects %s crossing and rejects non-crossing state",
    (_label, nonCrossing, crossing) => {
      expect(hasPendingOrderCrossedTrigger(nonCrossing)).toBe(false);
      expect(hasPendingOrderCrossedTrigger(crossing)).toBe(true);
    },
  );

  it("permits startup/recovery evaluation already beyond a trigger with no previous quote", () => {
    expect(
      hasPendingOrderCrossedTrigger(
        trigger({
          orderType: "STOP",
          currentQuote: { bid: "102", ask: "103" },
          requestedPrice: "101",
        }),
      ),
    ).toBe(true);
  });

  it.each([
    ["malformed requested price", trigger({ requestedPrice: "1e2" })],
    ["malformed current bid", trigger({ currentQuote: { bid: "NaN", ask: "1" } })],
    ["malformed current ask", trigger({ currentQuote: { bid: "1", ask: "NaN" } })],
    ["non-positive current bid", trigger({ currentQuote: { bid: "0", ask: "1" } })],
    ["current ask below bid", trigger({ currentQuote: { bid: "2", ask: "1" } })],
    ["malformed prior ask", trigger({ previousQuote: { bid: "1", ask: "NaN" } })],
    ["previous ask below bid", trigger({ previousQuote: { bid: "2", ask: "1" } })],
  ])("rejects %s", (_label, input) => {
    expect(() => isPendingOrderTriggered(input)).toThrow(PendingTriggerValidationError);
  });
});
