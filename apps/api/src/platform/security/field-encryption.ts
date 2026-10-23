import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DataKeyring } from "@propfirm/config/server";

/**
 * S-02 / A-02: AES-256-GCM field encryption with key ids so keys can rotate.
 *
 * Stored form: `v1:<kid>:<nonce>.<tag>.<ciphertext>`. Values written before key ids existed
 * have no prefix; they decrypt with the current key or, after a rotation, a previous key.
 * Each caller keeps its historical part encoding (`base64` for KYC, `base64url` for payout
 * destinations) so legacy values parse unchanged.
 */
export type FieldEncoding = "base64" | "base64url";

const VERSION = "v1";
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export class FieldEncryptionError extends Error {
  override readonly name = "FieldEncryptionError";
}

interface ResolvedKey {
  readonly id: string;
  readonly key: Buffer;
}

export class FieldCipher {
  readonly #current: ResolvedKey;
  readonly #all: readonly ResolvedKey[];

  constructor(
    keyring: DataKeyring,
    private readonly encoding: FieldEncoding,
  ) {
    const resolve = ({ id, keyBase64 }: { id: string; keyBase64: string }): ResolvedKey => {
      const key = Buffer.from(keyBase64, "base64");
      if (key.length !== 32) throw new FieldEncryptionError("FIELD_ENCRYPTION_KEY_INVALID");
      return { id, key };
    };
    this.#current = resolve(keyring.current);
    this.#all = [this.#current, ...keyring.previous.map(resolve)];
  }

  encrypt(plaintext: string): string {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#current.key, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const body = [nonce, cipher.getAuthTag(), encrypted]
      .map((part) => part.toString(this.encoding))
      .join(".");
    return `${VERSION}:${this.#current.id}:${body}`;
  }

  decrypt(stored: string): string {
    const prefixed = /^v1:([A-Za-z0-9_-]{1,32}):(.*)$/s.exec(stored);
    if (prefixed !== null) {
      const key = this.#all.find((candidate) => candidate.id === prefixed[1]);
      if (key === undefined) throw new FieldEncryptionError("FIELD_ENCRYPTION_KEY_UNKNOWN");
      return this.#open(key.key, prefixed[2]!);
    }
    // Legacy value without a key id: authentication identifies the key that wrote it.
    for (const key of this.#all) {
      try {
        return this.#open(key.key, stored);
      } catch (error) {
        if (!(error instanceof FieldEncryptionError) || error.message !== "FIELD_DECRYPT_FAILED")
          throw error;
      }
    }
    throw new FieldEncryptionError("FIELD_DECRYPT_FAILED");
  }

  #open(key: Buffer, body: string): string {
    const parts = body.split(".");
    if (parts.length !== 3) throw new FieldEncryptionError("FIELD_ENCRYPTED_VALUE_INVALID");
    const [nonce, tag, encrypted] = parts.map((part) => Buffer.from(part, this.encoding)) as [
      Buffer,
      Buffer,
      Buffer,
    ];
    // S-10: a truncated tag must never authenticate.
    if (nonce.length !== NONCE_BYTES || tag.length !== AUTH_TAG_BYTES) {
      throw new FieldEncryptionError("FIELD_ENCRYPTED_VALUE_INVALID");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    } catch {
      throw new FieldEncryptionError("FIELD_DECRYPT_FAILED");
    }
  }
}
