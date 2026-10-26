import { describe, expect, it } from "vitest";
import {
  identitySignalHash,
  normalizeDateOfBirth,
  normalizeDeviceId,
  normalizeEmailForLinkage,
  normalizeIp,
  normalizeKycIdentity,
  normalizePersonName,
  normalizePhone,
  normalizeWalletForLinkage,
} from "./normalize.js";

describe("F-01 signal normalisation (D-37)", () => {
  it("folds diacritics, case, punctuation, token order and split fields in names", () => {
    const base = normalizePersonName("Jose Maria", "Garcia");
    expect(normalizePersonName("JOSÉ", "María  García")).toBe(base);
    expect(normalizePersonName("Garcia,", "jose-maria")).toBe(base);
    expect(normalizePersonName("Søren", "Strauß")).toBe("soren strauss");
    expect(normalizePersonName("Zoë", "Ünal")).toBe("unal zoe");
    expect(normalizePersonName("  ", "...")).toBeNull();
  });

  it("combines name and a real ISO date of birth", () => {
    expect(normalizeKycIdentity("Ana", "Lee", "1990-02-28")).toBe("ana lee|1990-02-28");
    expect(normalizeKycIdentity("Ana", "Lee", "1990-02-29")).toBeNull();
    expect(normalizeKycIdentity("Ana", "Lee", "28/02/1990")).toBeNull();
    expect(normalizeDateOfBirth("2000-02-29")).toBe("2000-02-29");
    expect(normalizeDateOfBirth("1899-12-31")).toBeNull();
    expect(normalizeKycIdentity("", "", "1990-02-28")).toBeNull();
  });

  it("normalises email aliases without merging unrelated dotted addresses", () => {
    expect(normalizeEmailForLinkage("John.Doe+promo@Gmail.com")).toBe("johndoe@gmail.com");
    expect(normalizeEmailForLinkage("j.o.h.n.d.o.e@googlemail.com")).toBe("johndoe@gmail.com");
    expect(normalizeEmailForLinkage("john.doe+x@example.org")).toBe("john.doe@example.org");
    expect(normalizeEmailForLinkage("john.doe@example.org")).not.toBe(
      normalizeEmailForLinkage("johndoe@example.org"),
    );
    expect(normalizeEmailForLinkage("+tag@example.org")).toBeNull();
    expect(normalizeEmailForLinkage("nope")).toBeNull();
  });

  it("keeps phones only in unambiguous international form", () => {
    expect(normalizePhone("+94 77 123 4567")).toBe("94771234567");
    expect(normalizePhone("0094 (77) 123-4567")).toBe("94771234567");
    expect(normalizePhone("077 123 4567")).toBeNull();
    expect(normalizePhone("+0123456789")).toBeNull();
    expect(normalizePhone("+12")).toBeNull();
  });

  it("normalises wallets by address family", () => {
    const evm = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
    expect(normalizeWalletForLinkage(evm)).toBe(evm.toLowerCase());
    expect(normalizeWalletForLinkage("BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4")).toBe(
      "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    );
    const tron = "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE";
    expect(normalizeWalletForLinkage(` ${tron} `)).toBe(tron);
    expect(normalizeWalletForLinkage(tron.toLowerCase())).not.toBe(tron);
    expect(normalizeWalletForLinkage("short")).toBeNull();
  });

  it("accepts plausible device ids only", () => {
    expect(normalizeDeviceId("  device-1234  ")).toBe("device-1234");
    expect(normalizeDeviceId("abc")).toBeNull();
    expect(normalizeDeviceId("x".repeat(201))).toBeNull();
  });

  describe("IP prefixes", () => {
    it("keeps public IPv4 whole", () => {
      expect(normalizeIp("203.0.114.9")).toBe("203.0.114.9");
      expect(normalizeIp("8.8.8.8")).toBe("8.8.8.8");
    });

    it.each([
      "127.0.0.1",
      "0.0.0.0",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.10.10",
      "100.64.0.1",
      "100.127.255.254",
      "192.0.2.1",
      "198.51.100.7",
      "203.0.113.200",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd12:3456::1",
      "ff02::1",
      "2001:db8::1",
      "::ffff:10.0.0.1",
      "::ffff:127.0.0.1",
      "not-an-ip",
      "",
    ])("skips non-public or invalid %s", (address) => {
      expect(normalizeIp(address)).toBeNull();
    });

    it("keeps the boundaries just outside the private ranges", () => {
      expect(normalizeIp("172.15.255.255")).toBe("172.15.255.255");
      expect(normalizeIp("172.32.0.1")).toBe("172.32.0.1");
      expect(normalizeIp("100.63.255.255")).toBe("100.63.255.255");
      expect(normalizeIp("100.128.0.1")).toBe("100.128.0.1");
    });

    it("reduces IPv6 to the /64 and maps IPv4-mapped addresses", () => {
      expect(normalizeIp("2606:4700:4700::1111")).toBe("2606:4700:4700:0000::/64");
      expect(normalizeIp("2606:4700:4700:0:aaaa:bbbb:cccc:dddd")).toBe("2606:4700:4700:0000::/64");
      expect(normalizeIp("2606:4700:4700::1111")).toBe(normalizeIp("2606:4700:4700::2222"));
      expect(normalizeIp("2606:4700:4701::1")).not.toBe(normalizeIp("2606:4700:4700::1"));
      expect(normalizeIp("::ffff:8.8.4.4")).toBe("8.8.4.4");
    });
  });

  it("blind-indexes with domain separation and a keyed hash", () => {
    const keyA = Buffer.alloc(32, 1);
    const keyB = Buffer.alloc(32, 2);
    const a = identitySignalHash(keyA, "EMAIL", "x@y.z");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(identitySignalHash(keyA, "EMAIL", "x@y.z")).toBe(a);
    expect(identitySignalHash(keyB, "EMAIL", "x@y.z")).not.toBe(a);
    expect(identitySignalHash(keyA, "PHONE", "x@y.z")).not.toBe(a);
  });
});
