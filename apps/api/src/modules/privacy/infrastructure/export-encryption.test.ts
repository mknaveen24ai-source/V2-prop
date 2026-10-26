import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ExportCipher } from "./export-encryption.js";

const key = (seed: number) => Buffer.alloc(32, seed).toString("base64");
const ring = (
  current: string,
  id = "k1",
  previous: readonly { id: string; keyBase64: string }[] = [],
) => ({
  current: { id, keyBase64: current },
  previous,
});

describe("L-02 ExportCipher (AES-256-GCM at rest)", () => {
  const plaintext = Buffer.from("PK\u0003\u0004 pretend this is a zip with personal data");

  it("does not store a plaintext ZIP and decrypts back to the same bytes", () => {
    const cipher = new ExportCipher(ring(key(1)));
    const stored = cipher.encrypt(plaintext, "request-1:user-1");
    expect(stored.includes(plaintext)).toBe(false);
    expect(stored.subarray(0, 5).toString("ascii")).toBe("PVDX1");
    expect(stored.subarray(0, 2).toString("ascii")).not.toBe("PK");
    expect(cipher.decrypt(stored, "request-1:user-1").equals(plaintext)).toBe(true);
    // A fresh nonce per file.
    expect(cipher.encrypt(plaintext, "request-1:user-1").equals(stored)).toBe(false);
  });

  it("authenticates the request and owner, and every byte of the file", () => {
    const cipher = new ExportCipher(ring(key(1)));
    const stored = cipher.encrypt(plaintext, "request-1:user-1");
    expect(() => cipher.decrypt(stored, "request-2:user-1")).toThrow("EXPORT_FILE_INVALID");
    expect(() => cipher.decrypt(stored, "request-1:user-2")).toThrow("EXPORT_FILE_INVALID");
    for (const position of [stored.length - 1, 30, 7]) {
      const tampered = Buffer.from(stored);
      tampered[position] = tampered[position]! ^ 0x01;
      expect(() => cipher.decrypt(tampered, "request-1:user-1"), String(position)).toThrow();
    }
    expect(() => cipher.decrypt(stored.subarray(0, stored.length - 1), "request-1:user-1")).toThrow(
      "EXPORT_FILE_INVALID",
    );
    expect(() => cipher.decrypt(randomBytes(64), "request-1:user-1")).toThrow(
      "EXPORT_FILE_INVALID",
    );
    expect(() => cipher.decrypt(Buffer.alloc(0), "x")).toThrow("EXPORT_FILE_INVALID");
  });

  it("rotates keys: previous keys decrypt, a removed key does not", () => {
    const old = new ExportCipher(ring(key(1), "k1"));
    const stored = old.encrypt(plaintext, "ctx");
    const rotated = new ExportCipher(ring(key(2), "k2", [{ id: "k1", keyBase64: key(1) }]));
    expect(rotated.keyId).toBe("k2");
    expect(rotated.decrypt(stored, "ctx").equals(plaintext)).toBe(true);
    const dropped = new ExportCipher(ring(key(2), "k2"));
    expect(() => dropped.decrypt(stored, "ctx")).toThrow("EXPORT_ENCRYPTION_KEY_UNKNOWN");
    // Same id with different material fails authentication instead of returning garbage.
    const wrongMaterial = new ExportCipher(ring(key(3), "k1"));
    expect(() => wrongMaterial.decrypt(stored, "ctx")).toThrow("EXPORT_FILE_INVALID");
  });

  it("refuses a key that is not 32 bytes", () => {
    expect(() => new ExportCipher(ring(Buffer.alloc(16).toString("base64")))).toThrow(
      "EXPORT_ENCRYPTION_KEY_INVALID",
    );
  });
});
