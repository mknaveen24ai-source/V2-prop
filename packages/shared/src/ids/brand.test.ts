import { describe, expect, expectTypeOf, it } from "vitest";
import type { Brand } from "./index.js";

type FirstId = Brand<string, "FirstId">;
type SecondId = Brand<string, "SecondId">;

describe("Brand", () => {
  it("keeps the string runtime representation", () => {
    const id = "opaque-id" as FirstId;

    expect(id).toBe("opaque-id");
    expect(JSON.stringify({ id })).toBe('{"id":"opaque-id"}');
  });

  it("distinguishes brands at compile time", () => {
    expectTypeOf<FirstId>().toMatchTypeOf<string>();
    expectTypeOf<string>().not.toMatchTypeOf<FirstId>();
    expectTypeOf<FirstId>().not.toMatchTypeOf<SecondId>();
    expectTypeOf<SecondId>().not.toMatchTypeOf<FirstId>();
  });
});
