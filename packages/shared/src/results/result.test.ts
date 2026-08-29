import { describe, expect, expectTypeOf, it } from "vitest";
import { err, ok } from "./index.js";
import type { Err, Ok, Result } from "./index.js";

function describeResult(result: Result<string, Error>): string {
  if (result.ok) {
    expectTypeOf(result).toEqualTypeOf<Ok<string>>();
    return result.value;
  }

  expectTypeOf(result).toEqualTypeOf<Err<Error>>();
  return result.error.message;
}

describe("Result", () => {
  it("creates and narrows Ok values", () => {
    const result: Result<string, Error> = ok("accepted");

    expect(describeResult(result)).toBe("accepted");
  });

  it("creates and narrows Err values", () => {
    const result: Result<string, Error> = err(new Error("rejected"));

    expect(describeResult(result)).toBe("rejected");
  });
});
