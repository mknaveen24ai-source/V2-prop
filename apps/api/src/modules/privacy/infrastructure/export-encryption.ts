import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DataKeyring } from "@propfirm/config/server";

/**
 * L-02 (D-46): AES-256-GCM for the export file at rest. Layout (all binary):
 * `PVDX1` | key id length (1 byte) | key id | nonce (12) | tag (16) | ciphertext.
 * The request id and owner are authenticated as additional data, so a file cannot be swapped
 * between requests or users. Previous keys decrypt only, as for the KYC and payout keyrings.
 */
const MAGIC = Buffer.from("PVDX1", "ascii");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class ExportEncryptionError extends Error {
  override readonly name = "ExportEncryptionError";
}

interface ResolvedKey {
  readonly id: string;
  readonly key: Buffer;
}

export class ExportCipher {
  readonly #current: ResolvedKey;
  readonly #all: readonly ResolvedKey[];

  constructor(keyring: DataKeyring) {
    const resolve = ({ id, keyBase64 }: { id: string; keyBase64: string }): ResolvedKey => {
      const key = Buffer.from(keyBase64, "base64");
      if (key.length !== 32) throw new ExportEncryptionError("EXPORT_ENCRYPTION_KEY_INVALID");
      return { id, key };
    };
    this.#current = resolve(keyring.current);
    this.#all = [this.#current, ...keyring.previous.map(resolve)];
  }

  get keyId(): string {
    return this.#current.id;
  }

  encrypt(plaintext: Buffer, context: string): Buffer {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#current.key, nonce, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(context, "utf8"));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const id = Buffer.from(this.#current.id, "utf8");
    return Buffer.concat([
      MAGIC,
      Buffer.from([id.length]),
      id,
      nonce,
      cipher.getAuthTag(),
      encrypted,
    ]);
  }

  decrypt(stored: Buffer, context: string): Buffer {
    if (stored.length < MAGIC.length + 1 || !stored.subarray(0, MAGIC.length).equals(MAGIC))
      throw new ExportEncryptionError("EXPORT_FILE_INVALID");
    const idLength = stored[MAGIC.length]!;
    const headerEnd = MAGIC.length + 1 + idLength + NONCE_BYTES + TAG_BYTES;
    if (idLength === 0 || stored.length <= headerEnd)
      throw new ExportEncryptionError("EXPORT_FILE_INVALID");
    const id = stored.subarray(MAGIC.length + 1, MAGIC.length + 1 + idLength).toString("utf8");
    const key = this.#all.find((candidate) => candidate.id === id);
    if (key === undefined) throw new ExportEncryptionError("EXPORT_ENCRYPTION_KEY_UNKNOWN");
    const nonceStart = MAGIC.length + 1 + idLength;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key.key,
      stored.subarray(nonceStart, nonceStart + NONCE_BYTES),
      { authTagLength: TAG_BYTES },
    );
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(stored.subarray(nonceStart + NONCE_BYTES, headerEnd));
    try {
      return Buffer.concat([decipher.update(stored.subarray(headerEnd)), decipher.final()]);
    } catch {
      throw new ExportEncryptionError("EXPORT_FILE_INVALID");
    }
  }
}
