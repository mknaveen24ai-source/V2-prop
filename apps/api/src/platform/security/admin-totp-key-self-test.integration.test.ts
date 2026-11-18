import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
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
import { encryptTotpSecret } from "../../modules/auth/shared/index.js";
import type { RuntimeClients } from "../infrastructure/runtime-clients.js";
import {
  AdminTotpKeySelfTestBootGate,
  AdminTotpKeySelfTestError,
  assertTotpKeysReadable,
} from "./admin-totp-key-self-test.js";

/**
 * S-15 design 5: the API refuses to start, in every environment, when a stored admin TOTP value
 * names a key id that is not configured, or when a configured key cannot read the values stored
 * under its id (right id, wrong material). Empty tables pass; legacy values pass with the right key.
 */

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-11-18T09:00:00.000Z");
const SEED = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

const key = (): string => randomBytes(32).toString("base64");
const ring = (id: string, keyBase64: string, previous: DataKeyring["previous"] = []) => ({
  current: { id, keyBase64 },
  previous,
});

/** Today's stored form (no key id): base64url `nonce.tag.ciphertext`. */
function legacyValue(plaintext: string, base64Key: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(base64Key, "base64"), nonce, {
    authTagLength: 16,
  });
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
}

describe("S-15 admin TOTP key start-up self-test", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterEach(async () => resetDatabaseTables(database));

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  async function plantAdmin(totp: string | null): Promise<string> {
    const adminId = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Key Test','SUPER_ADMIN','ACTIVE',1,$3,$4,$5,$5,0)`,
      [adminId, `${adminId}@totp-self-test.example`, totp !== null, totp, NOW],
    );
    return adminId;
  }

  async function plantInvitation(creatorId: string, totp: string): Promise<void> {
    const invitedId = await plantAdmin(null);
    await database.client.query(
      `INSERT INTO admin_invitations
         (id,admin_id,token_hash,totp_secret_encrypted,created_by_admin_id,created_at,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$6)`,
      [randomUUID(), invitedId, randomBytes(32).toString("hex"), totp, creatorId, NOW],
    );
  }

  it("passes on empty tables and on admins without a TOTP seed", async () => {
    const current = ring("k1", key());
    await expect(assertTotpKeysReadable(database.client, current)).resolves.toEqual({
      admin_identities: {},
      admin_invitations: {},
    });
    await plantAdmin(null);
    await expect(assertTotpKeysReadable(database.client, current)).resolves.toEqual({
      admin_identities: {},
      admin_invitations: {},
    });
  });

  it("passes on legacy-only rows with the right key, current or previous, and refuses a wrong one", async () => {
    const oldKey = key();
    const creator = await plantAdmin(legacyValue(SEED, oldKey));
    await plantAdmin(legacyValue(SEED, oldKey));
    await plantInvitation(creator, legacyValue(SEED, oldKey));
    await expect(assertTotpKeysReadable(database.client, ring("k1", oldKey))).resolves.toEqual({
      admin_identities: { legacy: 2 },
      admin_invitations: { legacy: 1 },
    });
    await expect(
      assertTotpKeysReadable(database.client, ring("k2", key(), [{ id: "k1", keyBase64: oldKey }])),
    ).resolves.toEqual({ admin_identities: { legacy: 2 }, admin_invitations: { legacy: 1 } });
    const refused = assertTotpKeysReadable(database.client, ring("k1", key()));
    await expect(refused).rejects.toBeInstanceOf(AdminTotpKeySelfTestError);
    await expect(refused).rejects.toThrow(
      "TOTP_KEY_SELF_TEST_FAILED: the configured key legacy cannot read admin_identities",
    );
  });

  it("refuses when a stored key id has no configured key, naming the id only", async () => {
    const current = ring("k1", key());
    const orphan = encryptTotpSecret(SEED, ring("k9", key()));
    await plantAdmin(encryptTotpSecret(SEED, current));
    await plantAdmin(orphan);
    const refused = assertTotpKeysReadable(database.client, current);
    await expect(refused).rejects.toMatchObject({ code: "TOTP_KEY_SELF_TEST_FAILED" });
    await expect(refused).rejects.toThrow(
      "TOTP_KEY_SELF_TEST_FAILED: stored key id k9 has no configured key",
    );
    await expect(refused).rejects.not.toThrow(orphan);
  });

  it("refuses when the current id is configured with other key material", async () => {
    const real = ring("k1", key());
    const creator = await plantAdmin(encryptTotpSecret(SEED, real));
    await expect(assertTotpKeysReadable(database.client, real)).resolves.toEqual({
      admin_identities: { k1: 1 },
      admin_invitations: {},
    });
    await expect(assertTotpKeysReadable(database.client, ring("k1", key()))).rejects.toThrow(
      "TOTP_KEY_SELF_TEST_FAILED: the configured key k1 cannot read admin_identities",
    );
    // An invitation under a previous key id is probed with that key.
    const old = ring("k0", key());
    await plantInvitation(creator, encryptTotpSecret(SEED, old));
    await expect(
      assertTotpKeysReadable(database.client, ring("k1", real.current.keyBase64, [old.current])),
    ).resolves.toEqual({ admin_identities: { k1: 1 }, admin_invitations: { k0: 1 } });
    await expect(
      assertTotpKeysReadable(
        database.client,
        ring("k1", real.current.keyBase64, [{ id: "k0", keyBase64: key() }]),
      ),
    ).rejects.toThrow(
      "TOTP_KEY_SELF_TEST_FAILED: the configured key k0 cannot read admin_invitations",
    );
  });

  it("the boot gate reads the configured ring and refuses start on a failure", async () => {
    const gate = new AdminTotpKeySelfTestBootGate({ database: database.client } as RuntimeClients);
    await expect(gate.onApplicationBootstrap()).resolves.toBeUndefined();
    await plantAdmin(encryptTotpSecret(SEED, loadApiConfig().auth.admin.totpKeyring));
    await expect(gate.onApplicationBootstrap()).resolves.toBeUndefined();
    await plantAdmin(encryptTotpSecret(SEED, ring("k7", key())));
    await expect(gate.onApplicationBootstrap()).rejects.toThrow(
      "TOTP_KEY_SELF_TEST_FAILED: stored key id k7 has no configured key",
    );
  });
});
