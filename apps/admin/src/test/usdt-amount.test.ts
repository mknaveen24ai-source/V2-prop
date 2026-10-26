import { describe, expect, it } from "vitest";
import { usdtQuantityForNet } from "../lib/usdt-amount";

describe("D-53 USDT quantity prefill", () => {
  it("rounds a net with more than 6 decimals up on Tron and Ethereum", () => {
    expect(usdtQuantityForNet("123.45678901", "TRON_TRC20")).toBe("123.45679000");
    expect(usdtQuantityForNet("123.45678901", "ETHEREUM_ERC20")).toBe("123.45679000");
    expect(usdtQuantityForNet("0.00000001", "TRON_TRC20")).toBe("0.00000100");
    expect(usdtQuantityForNet("9.99999999", "TRON_TRC20")).toBe("10.00000000");
  });

  it("leaves a 6-decimal net and BEP20 alone", () => {
    expect(usdtQuantityForNet("123.45678900", "TRON_TRC20")).toBe("123.45678900");
    expect(usdtQuantityForNet("60.00000000", "ETHEREUM_ERC20")).toBe("60.00000000");
    expect(usdtQuantityForNet("123.45678901", "BSC_BEP20")).toBe("123.45678901");
    expect(usdtQuantityForNet("123.45678901", "bep20")).toBe("123.45678901");
  });

  it("does not guess when there is no net", () => {
    expect(usdtQuantityForNet(null, "TRON_TRC20")).toBeNull();
    expect(usdtQuantityForNet("60", "TRON_TRC20")).toBeNull();
    expect(usdtQuantityForNet("-1.00000000", "TRON_TRC20")).toBeNull();
  });
});
