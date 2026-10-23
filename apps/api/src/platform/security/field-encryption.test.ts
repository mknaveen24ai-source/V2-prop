import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FieldCipher } from "./field-encryption.js";

const key = (label: string): string =>
  createHash("sha256").update(`pipzora-legacy-fixture:${label}`).digest("base64");
const randomKey = (): string => randomBytes(32).toString("base64");

// Produced by the pre-S-02 encrypt functions (HEAD `drizzle-kyc-service.ts` `encrypt` and
// `drizzle-universal-payout-service.ts` `encryptDestination`) with the keys above.
const LEGACY = {
  kyc: "3L/zck5oW8RloZDo.zOpH/AMkXKyVYUjgmqmBCQ==.k3Ih/Q7kdJZ47EW6Uw==",
  payout: "yMpwNWksk2R8iBFH.GdjLRAh8YtG8DpI_8k7nnw.mv7JRgizHiuOQ-0DVmxy_b4qnXJE",
} as const;

describe("S-02 / A-02 field encryption keyrings", () => {
  it("decrypts pre-change KYC and payout ciphertexts with the current key", () => {
    const kyc = new FieldCipher(
      { current: { id: "k1", keyBase64: key("kyc") }, previous: [] },
      "base64",
    );
    const payout = new FieldCipher(
      { current: { id: "k1", keyBase64: key("payout") }, previous: [] },
      "base64url",
    );
    expect(kyc.decrypt(LEGACY.kyc)).toBe("Ada Lövelace");
    expect(payout.decrypt(LEGACY.payout)).toBe("TWallet_Universal_123");
  });

  it("writes v1:<kid> values and still reads legacy and old-kid values after a rotation", () => {
    const before = new FieldCipher(
      { current: { id: "k1", keyBase64: key("kyc") }, previous: [] },
      "base64",
    );
    const written = before.encrypt("1990-01-01");
    expect(written).toMatch(/^v1:k1:[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    const rotated = new FieldCipher(
      {
        current: { id: "k2", keyBase64: randomKey() },
        previous: [{ id: "k1", keyBase64: key("kyc") }],
      },
      "base64",
    );
    expect(rotated.decrypt(written)).toBe("1990-01-01");
    expect(rotated.decrypt(LEGACY.kyc)).toBe("Ada Lövelace");
    expect(rotated.encrypt("new")).toMatch(/^v1:k2:/);
    expect(rotated.decrypt(rotated.encrypt("round trip ✓"))).toBe("round trip ✓");
  });

  it("refuses unknown key ids, wrong keys, tampering and truncated tags (S-10)", () => {
    const cipher = new FieldCipher(
      { current: { id: "k1", keyBase64: key("kyc") }, previous: [] },
      "base64",
    );
    const stranger = new FieldCipher(
      { current: { id: "k9", keyBase64: randomKey() }, previous: [] },
      "base64",
    );
    const written = cipher.encrypt("secret");
    expect(() => stranger.decrypt(written)).toThrow("FIELD_ENCRYPTION_KEY_UNKNOWN");
    expect(() => stranger.decrypt(LEGACY.kyc)).toThrow("FIELD_DECRYPT_FAILED");
    const [prefix, body] = [written.slice(0, 6), written.slice(6)];
    const [nonce, tag, data] = body.split(".") as [string, string, string];
    const flipped = Buffer.from(data, "base64");
    flipped[0] = flipped[0]! ^ 1;
    expect(() => cipher.decrypt(`${prefix}${nonce}.${tag}.${flipped.toString("base64")}`)).toThrow(
      "FIELD_DECRYPT_FAILED",
    );
    for (const length of [4, 8, 12, 15]) {
      const truncated = Buffer.from(tag, "base64").subarray(0, length).toString("base64");
      expect(() => cipher.decrypt(`${prefix}${nonce}.${truncated}.${data}`)).toThrow(
        "FIELD_ENCRYPTED_VALUE_INVALID",
      );
    }
    expect(() => cipher.decrypt("not-a-ciphertext")).toThrow("FIELD_ENCRYPTED_VALUE_INVALID");
  });
});
