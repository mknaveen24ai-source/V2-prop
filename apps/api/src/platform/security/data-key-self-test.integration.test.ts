import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { loadApiConfig, type DataKeyring } from "@propfirm/config/server";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../infrastructure/runtime-clients.js";
import { FieldCipher } from "./field-encryption.js";
import { assertDataKeysReadable, DataKeySelfTestBootGate } from "./data-key-self-test.js";

/**
 * DB-02 design 5.2: the API refuses to start when the configured KYC key cannot read a value that
 * claims to be written under the current key id (same id, different key material). Empty tables pass.
 */

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-11-16T09:00:00.000Z");

describe("DB-02 data key start-up self-test", () => {
  let database: IsolatedTestDatabase;
  let keyring: DataKeyring;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    keyring = loadApiConfig().dataProtection.kyc.keyring;
  }, 30_000);

  afterEach(async () => resetDatabaseTables(database));

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  const sameIdOtherKey = (): DataKeyring => ({
    current: { id: keyring.current.id, keyBase64: randomBytes(32).toString("base64") },
    previous: [],
  });

  async function plantProfile(cipher: FieldCipher | null): Promise<string> {
    const userId = randomUUID();
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,(SELECT COALESCE(MAX(display_number),600000)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
      [userId, `${userId}@self-test.example`, NOW],
    );
    await database.client.query(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,marketing_consent,
         terms_accepted_at,privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at,
         first_name_encrypted,last_name_encrypted)
       VALUES ($1,'Ada','Lovelace','IN',false,$2,$2,$2,$2,$2,$3,$4)`,
      [userId, NOW, cipher?.encrypt("Ada") ?? null, cipher?.encrypt("Lovelace") ?? null],
    );
    return userId;
  }

  async function plantKycSubmission(userId: string, cipher: FieldCipher): Promise<void> {
    const caseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,status,created_at,submitted_at,version)
       VALUES ($1,$2,'COMPETITION','SUBMITTED',$3,$3,0)`,
      [caseId, userId, NOW],
    );
    await database.client.query(
      `INSERT INTO kyc_submissions
         (id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
          date_of_birth_encrypted,residential_address_encrypted,country_code,phone_encrypted,submitted_at)
       VALUES ($1,$2,1,$3,$4,$5,$6,'CH',$7,$8)`,
      [
        randomUUID(),
        caseId,
        cipher.encrypt("Ada"),
        cipher.encrypt("Lovelace"),
        cipher.encrypt("1990-01-02"),
        cipher.encrypt("1 Test Street"),
        cipher.encrypt("+41000000000"),
        NOW,
      ],
    );
  }

  it("passes on empty tables and on rows readable with the configured keyring", async () => {
    await expect(assertDataKeysReadable(database.client, keyring)).resolves.toEqual({
      kycSubmissionChecked: false,
      traderProfileChecked: false,
    });
    const userId = await plantProfile(new FieldCipher(keyring, "base64"));
    await plantKycSubmission(userId, new FieldCipher(keyring, "base64"));
    await plantProfile(null);
    await expect(assertDataKeysReadable(database.client, keyring)).resolves.toEqual({
      kycSubmissionChecked: true,
      traderProfileChecked: true,
    });
  });

  it("refuses when a profile name under the current key id does not decrypt", async () => {
    await plantProfile(new FieldCipher(sameIdOtherKey(), "base64"));
    const failure = assertDataKeysReadable(database.client, keyring);
    await expect(failure).rejects.toMatchObject({
      name: "DataKeySelfTestError",
      code: "DATA_KEY_SELF_TEST_FAILED",
      source: "trader_profiles",
    });
    await expect(failure).rejects.not.toThrow(/Ada|v1:/);
  });

  it("refuses when a KYC submission under the current key id does not decrypt", async () => {
    const userId = await plantProfile(new FieldCipher(keyring, "base64"));
    await plantKycSubmission(userId, new FieldCipher(sameIdOtherKey(), "base64"));
    await expect(assertDataKeysReadable(database.client, keyring)).rejects.toMatchObject({
      code: "DATA_KEY_SELF_TEST_FAILED",
      source: "kyc_submissions",
    });
  });

  it("ignores values under another key id (they decrypt through the previous keys at read time)", async () => {
    await plantProfile(
      new FieldCipher(
        { current: { id: "retired", keyBase64: randomBytes(32).toString("base64") }, previous: [] },
        "base64",
      ),
    );
    await expect(assertDataKeysReadable(database.client, keyring)).resolves.toEqual({
      kycSubmissionChecked: false,
      traderProfileChecked: false,
    });
  });

  it("the boot gate refuses start with the configured key when the data was written under another", async () => {
    await plantProfile(new FieldCipher(sameIdOtherKey(), "base64"));
    const gate = new DataKeySelfTestBootGate({ database: database.client } as RuntimeClients);
    await expect(gate.onApplicationBootstrap()).rejects.toMatchObject({
      code: "DATA_KEY_SELF_TEST_FAILED",
    });
    await resetDatabaseTables(database);
    await expect(gate.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
