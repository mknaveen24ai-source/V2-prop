import { createHmac, randomBytes } from "node:crypto";
import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import {
  ERASED_PROFILE_NAME,
  normalizeProfileNameForSearch,
  profileName,
  ProfileNameCodec,
} from "./profile-name.js";

const key = (): string => randomBytes(32).toString("base64");

function codec(kycKey = key(), hmacKey = key(), id = "k1") {
  return new ProfileNameCodec({
    kyc: { keyring: { current: { id, keyBase64: kycKey }, previous: [] } },
    identityLinkage: { hmacKeyBase64: hmacKey },
  });
}

afterEach(() => vi.restoreAllMocks());

describe("DB-02 profile name codec", () => {
  it("encrypts both names as v1:<kid> KYC ciphertext that the KYC keyring decrypts", () => {
    const kycKey = key();
    const names = codec(kycKey);
    const encoded = names.encode("Ada", "Lövelace");
    expect(encoded.firstNameEncrypted).toMatch(/^v1:k1:[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\./);
    expect(encoded.lastNameEncrypted).toMatch(/^v1:k1:/);
    expect(encoded.firstNameEncrypted).not.toContain("Ada");
    // Same keyring and encoding as the KYC submission fields.
    const kyc = new FieldCipher(
      { current: { id: "k1", keyBase64: kycKey }, previous: [] },
      "base64",
    );
    expect(kyc.decrypt(encoded.firstNameEncrypted)).toBe("Ada");
    expect(names.decrypt(encoded.lastNameEncrypted)).toBe("Lövelace");
  });

  it("normalizes NFKC first, then lowercases, so characters NFKC turns into capitals still match", () => {
    // NFKC maps these to capital letters: lowercasing first would leave the capitals in place.
    expect(normalizeProfileNameForSearch("℡")).toBe("tel");
    expect(normalizeProfileNameForSearch("ℌans")).toBe("hans");
    expect(normalizeProfileNameForSearch("㎒")).toBe("mhz");
    expect(normalizeProfileNameForSearch("　Ａda  Ｌovelace ")).toBe("ada lovelace");
    const names = codec();
    expect(names.searchHash("℡")).toBe(names.searchHash("tel"));
    expect(names.searchHash("ℌans")).toBe(names.searchHash("Hans"));
  });

  it("hashes with the linkage key, the domain label and collapsed(lower(NFKC)) input", () => {
    const hmacKey = key();
    const names = codec(key(), hmacKey);
    const expected = createHmac("sha256", Buffer.from(hmacKey, "base64"))
      .update("profile-name:v1|ada lovelace", "utf8")
      .digest("hex");
    expect(names.searchHash("  Ada   LOVELACE ")).toBe(expected);
    expect(names.searchHash("ada \tlovelace")).toBe(expected);
    expect(names.searchHash("Ada Lovelace")).toMatch(/^[0-9a-f]{64}$/);
    // NFKC: full-width letters and the "fi" ligature fold to their plain forms.
    expect(names.searchHash("Ａｄａ")).toBe(names.searchHash("ada"));
    expect(names.searchHash("ﬁona")).toBe(names.searchHash("Fiona"));
    expect(names.searchHash("Ada")).not.toBe(names.searchHash("Adam"));
    // Another key gives another hash: the index is keyed, never a plain digest of the name.
    expect(codec(key(), key()).searchHash("Ada")).not.toBe(names.searchHash("Ada"));
    expect(normalizeProfileNameForSearch("  Ada \n  Lovelace  ")).toBe("ada lovelace");
  });

  it("encode gives both search hashes of the names", () => {
    const names = codec();
    const encoded = names.encode("Grace", "Hopper");
    expect(encoded.firstNameSearchHmac).toBe(names.searchHash("grace"));
    expect(encoded.lastNameSearchHmac).toBe(names.searchHash("HOPPER"));
  });
});

describe("DB-02 profileName read helper", () => {
  it("prefers the decrypted ciphertext over a stale plaintext copy", () => {
    const names = codec();
    const encoded = names.encode("Ada", "Lovelace");
    const read = profileName(
      {
        first_name: "Stale",
        last_name: "Copy",
        first_name_encrypted: encoded.firstNameEncrypted,
        last_name_encrypted: encoded.lastNameEncrypted,
      },
      names,
    );
    expect(read).toEqual({ firstName: "Ada", lastName: "Lovelace", errorCode: null });
  });

  it("falls back to plaintext while no ciphertext exists, without building a codec", () => {
    const factory = vi.fn(() => codec());
    expect(
      profileName(
        {
          first_name: "Ada",
          last_name: "Trader",
          first_name_encrypted: null,
          last_name_encrypted: null,
        },
        factory,
      ),
    ).toEqual({ firstName: "Ada", lastName: "Trader", errorCode: null });
    expect(profileName({ first_name: "Ada", last_name: "Trader" }, factory)).toMatchObject({
      firstName: "Ada",
    });
    expect(factory).not.toHaveBeenCalled();
  });

  it("gives [erased] for an erased row and null names when there is no profile row", () => {
    const names = codec();
    expect(
      profileName(
        {
          first_name: ERASED_PROFILE_NAME,
          last_name: ERASED_PROFILE_NAME,
          first_name_encrypted: null,
          last_name_encrypted: null,
        },
        names,
      ),
    ).toEqual({ firstName: "[erased]", lastName: "[erased]", errorCode: null });
    expect(
      profileName(
        {
          first_name: null,
          last_name: null,
          first_name_encrypted: null,
          last_name_encrypted: null,
        },
        names,
      ),
    ).toEqual({ firstName: null, lastName: null, errorCode: null });
  });

  it("a decrypt failure gives null names and a scrubbed code, never a throw or a logged value", () => {
    const writer = codec(key(), key(), "k1");
    const reader = codec(key(), key(), "k1");
    const encoded = writer.encode("Ada", "Lovelace");
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const read = profileName(
      {
        first_name: "Ada",
        last_name: "Lovelace",
        first_name_encrypted: encoded.firstNameEncrypted,
        last_name_encrypted: encoded.lastNameEncrypted,
      },
      reader,
    );
    expect(read).toEqual({
      firstName: null,
      lastName: null,
      errorCode: "PROFILE_NAME_DECRYPT_FAILED",
    });
    const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("PROFILE_NAME_DECRYPT_FAILED");
    expect(logged).toContain("FIELD_DECRYPT_FAILED");
    expect(logged).not.toContain("Ada");
    expect(logged).not.toContain("Lovelace");
    expect(logged).not.toContain(encoded.firstNameEncrypted);
    expect(logged).not.toContain("v1:");
  });

  it("an unknown key id is also a scrubbed failure", () => {
    const encoded = codec(key(), key(), "old").encode("Ada", "Lovelace");
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    expect(
      profileName(
        {
          first_name: "Ada",
          last_name: "Lovelace",
          first_name_encrypted: encoded.firstNameEncrypted,
          last_name_encrypted: encoded.lastNameEncrypted,
        },
        codec(key(), key(), "k1"),
      ),
    ).toMatchObject({ firstName: null, lastName: null, errorCode: "PROFILE_NAME_DECRYPT_FAILED" });
  });
});
