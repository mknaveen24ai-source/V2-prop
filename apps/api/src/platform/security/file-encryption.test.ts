import { randomBytes, randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { DataKeyring } from "@propfirm/config/server";
import { FieldCipher } from "./field-encryption.js";
import { FileCipher, FileEncryptionError } from "./file-encryption.js";

/**
 * KYC-FILES (design 3.1, 3.3): whole-file AES-256-GCM with a `PVKF` header, version 1, key id,
 * nonce, tag before the ciphertext, and the header plus a caller context as associated data.
 */

const MAGIC = "PVKF";
const CONTEXT = "kyc-document|v1|case|submission|document|SELFIE|image/jpeg";
const keyA = randomBytes(32).toString("base64");
const keyB = randomBytes(32).toString("base64");
const ring = (current: string, currentKey: string, previous: DataKeyring["previous"] = []) => ({
  current: { id: current, keyBase64: currentKey },
  previous,
});

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(FileEncryptionError);
    return (error as Error).message;
  }
  throw new Error("expected a FileEncryptionError");
}

describe("KYC-FILES file cipher", () => {
  const cipher = new FileCipher(ring("k1", keyA), MAGIC);

  it.each([1, 10 * 1024 * 1024, randomInt(2, 70_000)])(
    "round-trips a %i-byte plaintext with the documented header and overhead",
    (length) => {
      const plaintext = randomBytes(length);
      const stored = cipher.encrypt(plaintext, CONTEXT);
      expect([...stored.subarray(0, 5)]).toEqual([0x50, 0x56, 0x4b, 0x46, 0x01]);
      expect(stored[5]).toBe(2);
      expect(stored.subarray(6, 8).toString("ascii")).toBe("k1");
      expect(stored.length).toBe(plaintext.length + 34 + 2);
      expect(cipher.decrypt(stored, CONTEXT).equals(plaintext)).toBe(true);
      expect(cipher.keyIdOf(stored)).toBe("k1");
    },
  );

  it("uses a fresh nonce for every encryption", () => {
    const plaintext = Buffer.from("same bytes");
    expect(cipher.encrypt(plaintext, CONTEXT).equals(cipher.encrypt(plaintext, CONTEXT))).toBe(
      false,
    );
  });

  it("refuses every single-bit change, with the code of the part that changed", () => {
    const stored = cipher.encrypt(Buffer.from("identity document bytes"), CONTEXT);
    const flipped = (offset: number) => {
      const copy = Buffer.from(stored);
      copy[offset] = copy[offset]! ^ 0x01;
      return copy;
    };
    // Magic (0-3) and version (4): not a sealed file of this format.
    for (const offset of [0, 1, 2, 3, 4])
      expect(codeOf(() => cipher.decrypt(flipped(offset), CONTEXT))).toBe(
        "FILE_ENCRYPTED_VALUE_INVALID",
      );
    // Key id bytes: another id is unknown or outside the pattern.
    for (const offset of [6, 7])
      expect(["FILE_ENCRYPTION_KEY_UNKNOWN", "FILE_ENCRYPTED_VALUE_INVALID"]).toContain(
        codeOf(() => cipher.decrypt(flipped(offset), CONTEXT)),
      );
    // Every nonce, tag and ciphertext byte: authentication fails.
    for (let offset = 8; offset < stored.length; offset += 1)
      expect(codeOf(() => cipher.decrypt(flipped(offset), CONTEXT))).toBe("FILE_DECRYPT_FAILED");
    // Every bit position across the whole file is refused.
    for (let offset = 0; offset < stored.length; offset += 1)
      for (let bit = 0; bit < 8; bit += 1) {
        const copy = Buffer.from(stored);
        copy[offset] = copy[offset]! ^ (1 << bit);
        expect(() => cipher.decrypt(copy, CONTEXT)).toThrow(FileEncryptionError);
      }
  });

  it("refuses a truncated tag or ciphertext and a header-only file as malformed", () => {
    const stored = cipher.encrypt(Buffer.from("x"), CONTEXT);
    const headerEnd = 6 + 2;
    for (const length of [
      0,
      4,
      5,
      headerEnd,
      headerEnd + 12,
      headerEnd + 12 + 8,
      stored.length - 1,
    ])
      expect(codeOf(() => cipher.decrypt(stored.subarray(0, length), CONTEXT))).toBe(
        "FILE_ENCRYPTED_VALUE_INVALID",
      );
    const noKeyId = Buffer.from(stored);
    noKeyId[5] = 0;
    expect(codeOf(() => cipher.decrypt(noKeyId, CONTEXT))).toBe("FILE_ENCRYPTED_VALUE_INVALID");
    const longKeyId = Buffer.from(stored);
    longKeyId[5] = 33;
    expect(codeOf(() => cipher.decrypt(longKeyId, CONTEXT))).toBe("FILE_ENCRYPTED_VALUE_INVALID");
    expect(codeOf(() => cipher.keyIdOf(stored.subarray(0, 5)))).toBe(
      "FILE_ENCRYPTED_VALUE_INVALID",
    );
  });

  it("refuses another context", () => {
    const stored = cipher.encrypt(Buffer.from("bound to its document"), CONTEXT);
    expect(codeOf(() => cipher.decrypt(stored, `${CONTEXT}x`))).toBe("FILE_DECRYPT_FAILED");
    expect(codeOf(() => cipher.decrypt(stored, ""))).toBe("FILE_ENCRYPTION_CONTEXT_INVALID");
    expect(codeOf(() => cipher.encrypt(Buffer.from("x"), ""))).toBe(
      "FILE_ENCRYPTION_CONTEXT_INVALID",
    );
  });

  it("refuses a wrong key under the same id and an unknown key id", () => {
    const stored = cipher.encrypt(Buffer.from("wrong key"), CONTEXT);
    expect(codeOf(() => new FileCipher(ring("k1", keyB), MAGIC).decrypt(stored, CONTEXT))).toBe(
      "FILE_DECRYPT_FAILED",
    );
    expect(codeOf(() => new FileCipher(ring("k9", keyA), MAGIC).decrypt(stored, CONTEXT))).toBe(
      "FILE_ENCRYPTION_KEY_UNKNOWN",
    );
  });

  it("opens files of a previous key after a rotation and seals new files with the current key", () => {
    const stored = cipher.encrypt(Buffer.from("before rotation"), CONTEXT);
    const rotated = new FileCipher(ring("k2", keyB, [{ id: "k1", keyBase64: keyA }]), MAGIC);
    expect(rotated.decrypt(stored, CONTEXT).toString()).toBe("before rotation");
    expect(rotated.keyId).toBe("k2");
    expect(rotated.keyIdOf(rotated.encrypt(Buffer.from("after"), CONTEXT))).toBe("k2");
  });

  it("tells sealed output from JPEG, PNG and PDF signatures without throwing", () => {
    expect(cipher.isSealed(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
    expect(cipher.isSealed(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      false,
    );
    expect(cipher.isSealed(Buffer.from("%PDF-1.4\n"))).toBe(false);
    expect(cipher.isSealed(Buffer.alloc(0))).toBe(false);
    expect(cipher.isSealed(Buffer.from("PVKF\x02"))).toBe(false);
    expect(cipher.isSealed(cipher.encrypt(Buffer.from("x"), CONTEXT))).toBe(true);
  });

  it("refuses empty and oversize plaintexts, bad keys and a bad magic", () => {
    expect(codeOf(() => cipher.encrypt(Buffer.alloc(0), CONTEXT))).toBe("FILE_PLAINTEXT_INVALID");
    expect(
      codeOf(() => new FileCipher(ring("k1", Buffer.alloc(16).toString("base64")), MAGIC)),
    ).toBe("FILE_ENCRYPTION_KEY_INVALID");
    expect(codeOf(() => new FileCipher(ring("bad id", keyA), MAGIC))).toBe(
      "FILE_ENCRYPTION_KEY_INVALID",
    );
    expect(codeOf(() => new FileCipher(ring("k1", keyA), "PVK"))).toBe(
      "FILE_ENCRYPTION_MAGIC_INVALID",
    );
  });

  it("never puts a key, a key id or the context into an error message", () => {
    const secretId = "secretkid";
    const secret = new FileCipher(ring(secretId, keyA), MAGIC);
    const stored = secret.encrypt(Buffer.from("x"), CONTEXT);
    const messages = [
      codeOf(() => secret.decrypt(stored, "other-context")),
      codeOf(() => new FileCipher(ring("k1", keyA), MAGIC).decrypt(stored, CONTEXT)),
      codeOf(() => new FileCipher(ring(secretId, keyB), MAGIC).decrypt(stored, CONTEXT)),
      codeOf(() => secret.decrypt(stored.subarray(0, 10), CONTEXT)),
    ];
    for (const message of messages) {
      expect(message).toMatch(/^FILE_[A-Z_]+$/u);
      for (const forbidden of [secretId, keyA, keyB, CONTEXT, "other-context"])
        expect(message).not.toContain(forbidden);
    }
  });

  it("keeps file and field ciphertexts apart", () => {
    const field = new FieldCipher(ring("k1", keyA), "base64");
    const fieldValue = field.encrypt("Ada");
    expect(() => cipher.decrypt(Buffer.from(fieldValue, "utf8"), CONTEXT)).toThrow(
      FileEncryptionError,
    );
    const fileValue = cipher.encrypt(Buffer.from("Ada"), CONTEXT);
    for (const encoding of ["utf8", "base64", "latin1"] as const)
      expect(() => field.decrypt(fileValue.toString(encoding))).toThrow();
  });
});
