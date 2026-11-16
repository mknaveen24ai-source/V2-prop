import { createHmac } from "node:crypto";
import { Logger } from "@nestjs/common";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { FieldCipher, FieldEncryptionError } from "../../../platform/security/field-encryption.js";

/**
 * DB-02 (D-84): trader first and last names at rest.
 *
 * - Ciphertext: AES-256-GCM under the KYC keyring, stored as `v1:<kid>:...` exactly like the KYC
 *   submission fields (`base64` parts).
 * - Search hash: HMAC-SHA-256 with the identity-linkage key (no new secret) over
 *   `"profile-name:v1|" + trim(collapse_spaces(lowercase(NFKC(value))))`, 64 lowercase hex. The Admin
 *   search matches the full first name or the full last name exactly; rotating the linkage key
 *   needs `backfill-profile-names --rehash`.
 *
 * Plaintext is still written alongside (rollback safety) until row DB-02B.
 */
export const ERASED_PROFILE_NAME = "[erased]";
export const PROFILE_NAME_DECRYPT_FAILED = "PROFILE_NAME_DECRYPT_FAILED";
const SEARCH_DOMAIN = "profile-name:v1|";

/** NFKC first (it can produce capitals, "℡" becomes "TEL"), then lowercase, collapse spaces, trim. */
export function normalizeProfileNameForSearch(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

export interface EncodedProfileName {
  readonly firstNameEncrypted: string;
  readonly lastNameEncrypted: string;
  readonly firstNameSearchHmac: string;
  readonly lastNameSearchHmac: string;
}

export interface NameDecryptor {
  decrypt(stored: string): string;
}

type ProfileNameProtection = Readonly<{
  kyc: Readonly<{ keyring: ApiConfig["dataProtection"]["kyc"]["keyring"] }>;
  identityLinkage: ApiConfig["dataProtection"]["identityLinkage"];
}>;

export class ProfileNameCodec implements NameDecryptor {
  readonly #cipher: FieldCipher;
  readonly #hmacKey: Buffer;

  constructor(protection: ProfileNameProtection) {
    this.#cipher = new FieldCipher(protection.kyc.keyring, "base64");
    this.#hmacKey = Buffer.from(protection.identityLinkage.hmacKeyBase64, "base64");
  }

  encrypt(value: string): string {
    return this.#cipher.encrypt(value);
  }

  decrypt(stored: string): string {
    return this.#cipher.decrypt(stored);
  }

  searchHash(value: string): string {
    return createHmac("sha256", this.#hmacKey)
      .update(`${SEARCH_DOMAIN}${normalizeProfileNameForSearch(value)}`, "utf8")
      .digest("hex");
  }

  encode(firstName: string, lastName: string): EncodedProfileName {
    return Object.freeze({
      firstNameEncrypted: this.encrypt(firstName),
      lastNameEncrypted: this.encrypt(lastName),
      firstNameSearchHmac: this.searchHash(firstName),
      lastNameSearchHmac: this.searchHash(lastName),
    });
  }
}

/** One codec per caller, built on first use from the API configuration (tests may inject one). */
export function lazyProfileNameCodec(injected?: ProfileNameCodec): () => ProfileNameCodec {
  let codec = injected;
  return () => (codec ??= new ProfileNameCodec(loadApiConfig().dataProtection));
}

export interface ProfileNameRow {
  readonly first_name: string | null;
  readonly last_name: string | null;
  readonly first_name_encrypted?: string | null;
  readonly last_name_encrypted?: string | null;
}

export interface ProfileName {
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly errorCode: typeof PROFILE_NAME_DECRYPT_FAILED | null;
}

const logger = new Logger("ProfileName");

/**
 * The one read path for profile names: an erased row reads `[erased]`; otherwise the decrypted
 * ciphertext wins, and the plaintext copy is used only while no ciphertext exists. A value that
 * cannot be decrypted gives `null` names and a code (logged without any value or user id), so one
 * bad row never fails a whole list. The codec is only built when a row carries ciphertext.
 */
export function profileName(
  row: ProfileNameRow,
  cipher: NameDecryptor | (() => NameDecryptor),
): ProfileName {
  const encryptedFirst = row.first_name_encrypted ?? null;
  const encryptedLast = row.last_name_encrypted ?? null;
  if (row.first_name === ERASED_PROFILE_NAME && encryptedFirst === null) {
    return Object.freeze({
      firstName: ERASED_PROFILE_NAME,
      lastName: ERASED_PROFILE_NAME,
      errorCode: null,
    });
  }
  if (encryptedFirst === null || encryptedLast === null) {
    return Object.freeze({ firstName: row.first_name, lastName: row.last_name, errorCode: null });
  }
  const decryptor = typeof cipher === "function" ? cipher() : cipher;
  try {
    return Object.freeze({
      firstName: decryptor.decrypt(encryptedFirst),
      lastName: decryptor.decrypt(encryptedLast),
      errorCode: null,
    });
  } catch (error) {
    const cause = error instanceof FieldEncryptionError ? error.message : "FIELD_DECRYPT_ERROR";
    logger.warn(JSON.stringify({ event: PROFILE_NAME_DECRYPT_FAILED, cause }));
    return Object.freeze({
      firstName: null,
      lastName: null,
      errorCode: PROFILE_NAME_DECRYPT_FAILED,
    });
  }
}

/** `first last` as one display string (the review queue), or null when nothing is readable. */
export function profileDisplayName(name: ProfileName): string | null {
  const joined = [name.firstName, name.lastName]
    .filter((part): part is string => part !== null)
    .join(" ")
    .trim();
  return joined === "" ? null : joined;
}
