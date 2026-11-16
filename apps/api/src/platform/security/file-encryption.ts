import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DataKeyring } from "@propfirm/config/server";

/**
 * KYC-FILES (D-84): whole-file AES-256-GCM for private files at rest. Layout (all binary):
 * magic (4 ASCII bytes) | version 0x01 | key id length L (1..32) | key id | nonce (12) | tag (16) |
 * ciphertext (N >= 1). The header bytes and a caller context are the associated data, so a file
 * cannot be moved to another record, and a changed header does not authenticate. The whole buffer is
 * authenticated before any plaintext is returned. Errors are codes only: never a key, a key id,
 * the context, a path or file bytes. `field-encryption.ts` and the DSAR export cipher stay separate.
 */

const VERSION = 0x01;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/u;
/** Sanity cap, far below the GCM limit per key and nonce (about 64 GiB). */
export const FILE_ENCRYPTION_MAX_PLAINTEXT_BYTES = 64 * 1024 * 1024;

export class FileEncryptionError extends Error {
  override readonly name = "FileEncryptionError";
}

interface ResolvedKey {
  readonly id: string;
  readonly key: Buffer;
}

interface ParsedHeader {
  readonly keyId: string;
  readonly headerEnd: number;
}

export class FileCipher {
  readonly #magic: Buffer;
  readonly #current: ResolvedKey;
  readonly #all: readonly ResolvedKey[];

  constructor(keyring: DataKeyring, magic: string) {
    if (!/^[\x21-\x7e]{4}$/u.test(magic))
      throw new FileEncryptionError("FILE_ENCRYPTION_MAGIC_INVALID");
    this.#magic = Buffer.from(magic, "ascii");
    const resolve = ({ id, keyBase64 }: { id: string; keyBase64: string }): ResolvedKey => {
      const key = Buffer.from(keyBase64, "base64");
      if (key.length !== 32 || !KEY_ID.test(id))
        throw new FileEncryptionError("FILE_ENCRYPTION_KEY_INVALID");
      return { id, key };
    };
    this.#current = resolve(keyring.current);
    this.#all = [this.#current, ...keyring.previous.map(resolve)];
  }

  get keyId(): string {
    return this.#current.id;
  }

  /** Magic and version only; never throws. */
  isSealed(stored: Uint8Array): boolean {
    return (
      stored.length > this.#magic.length &&
      this.#magic.equals(Buffer.from(stored.subarray(0, this.#magic.length))) &&
      stored[this.#magic.length] === VERSION
    );
  }

  keyIdOf(stored: Uint8Array): string {
    return this.#parse(stored).keyId;
  }

  encrypt(plaintext: Buffer, context: string): Buffer {
    const contextBytes = this.#context(context);
    if (plaintext.length === 0 || plaintext.length > FILE_ENCRYPTION_MAX_PLAINTEXT_BYTES)
      throw new FileEncryptionError("FILE_PLAINTEXT_INVALID");
    const id = Buffer.from(this.#current.id, "ascii");
    const header = Buffer.concat([this.#magic, Buffer.from([VERSION, id.length]), id]);
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#current.key, nonce, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.concat([header, contextBytes]));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([header, nonce, cipher.getAuthTag(), encrypted]);
  }

  decrypt(stored: Buffer, context: string): Buffer {
    const contextBytes = this.#context(context);
    const { keyId, headerEnd } = this.#parse(stored);
    const key = this.#all.find((candidate) => candidate.id === keyId);
    if (key === undefined) throw new FileEncryptionError("FILE_ENCRYPTION_KEY_UNKNOWN");
    const nonce = stored.subarray(headerEnd, headerEnd + NONCE_BYTES);
    const tag = stored.subarray(headerEnd + NONCE_BYTES, headerEnd + NONCE_BYTES + TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", key.key, nonce, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.concat([stored.subarray(0, headerEnd), contextBytes]));
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([
        decipher.update(stored.subarray(headerEnd + NONCE_BYTES + TAG_BYTES)),
        decipher.final(),
      ]);
    } catch {
      throw new FileEncryptionError("FILE_DECRYPT_FAILED");
    }
  }

  #context(context: string): Buffer {
    if (context.length === 0) throw new FileEncryptionError("FILE_ENCRYPTION_CONTEXT_INVALID");
    return Buffer.from(context, "utf8");
  }

  #parse(stored: Uint8Array): ParsedHeader {
    const magicLength = this.#magic.length;
    if (!this.isSealed(stored) || stored.length < magicLength + 2)
      throw new FileEncryptionError("FILE_ENCRYPTED_VALUE_INVALID");
    const idLength = stored[magicLength + 1]!;
    const headerEnd = magicLength + 2 + idLength;
    // S-10 pattern: a truncated tag, or a file with no ciphertext byte, never authenticates.
    if (idLength < 1 || idLength > 32 || stored.length < headerEnd + NONCE_BYTES + TAG_BYTES + 1)
      throw new FileEncryptionError("FILE_ENCRYPTED_VALUE_INVALID");
    const keyId = Buffer.from(stored.subarray(magicLength + 2, headerEnd)).toString("latin1");
    if (!KEY_ID.test(keyId)) throw new FileEncryptionError("FILE_ENCRYPTED_VALUE_INVALID");
    return { keyId, headerEnd };
  }
}
