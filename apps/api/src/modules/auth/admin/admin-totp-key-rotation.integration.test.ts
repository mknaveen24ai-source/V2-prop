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
import { generate, generateSecret } from "otplib";
import { createClient } from "redis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { AdminGovernanceService } from "../../admin-governance/admin-governance.service.js";
import {
  decryptTotpSecret,
  encryptTotpSecret,
  hashPassword,
  type AuthTokenDeliveryMessage,
  type AuthTokenDeliveryPort,
} from "../shared/index.js";
import { AdminAuthService } from "./admin-auth.service.js";
import {
  rewrapAdminTotp,
  runAdminTotpRewrapCommand,
  type AdminTotpRewrapOptions,
} from "./admin-totp-rewrap.js";

/**
 * S-15: admin TOTP seeds carry a key id, so the key can rotate. Enrolled admins keep signing in
 * through a rotation, the re-encryption job moves every stored value to the current key without
 * signing anyone out, and the old key can then be removed.
 */

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const PASSWORD = "correct horse battery staple";
const NOW = new Date("2026-11-18T09:00:00.000Z");
const LOCK_NAME = "prop-venturas:admin-totp-rewrap";
/** A successful second factor returns a signed access token. */
const SIGNED_IN: unknown = expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/);

type TotpTable = "admin_identities" | "admin_invitations";

const OLD_KEY = randomBytes(32).toString("base64");
const NEW_KEY = randomBytes(32).toString("base64");
const BEFORE_ROTATION = {
  ADMIN_TOTP_ENCRYPTION_KEY: OLD_KEY,
  ADMIN_TOTP_ENCRYPTION_KEY_ID: "k1",
  ADMIN_TOTP_PREVIOUS_KEYS: "",
};
const ROTATED = {
  ADMIN_TOTP_ENCRYPTION_KEY: NEW_KEY,
  ADMIN_TOTP_ENCRYPTION_KEY_ID: "k2",
  ADMIN_TOTP_PREVIOUS_KEYS: `k1:${OLD_KEY}`,
};
const OLD_KEY_RETIRED = { ...ROTATED, ADMIN_TOTP_PREVIOUS_KEYS: "" };
type KeyEnvironment = typeof BEFORE_ROTATION;

/** Today's stored form (no key id): base64url `nonce.tag.ciphertext`. */
function legacyValue(plaintext: string, base64Key: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(base64Key, "base64"), nonce, {
    authTagLength: 16,
  });
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
}

describe("S-15 admin TOTP key rotation against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let clients: RuntimeClients;
  const config = loadApiConfig();
  const redis = createClient({ url: config.redis.url });
  const deliveries: AuthTokenDeliveryMessage[] = [];
  const delivery: AuthTokenDeliveryPort = {
    prepare(message) {
      deliveries.push(message);
      return "encrypted-fixture-message";
    },
  };

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    await redis.connect();
    clients = {
      database: database.client,
      readinessDatabase: database.client,
      redis,
      connect: () => Promise.resolve(),
      onApplicationShutdown: () => Promise.resolve(),
    };
  }, 30_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
    deliveries.length = 0;
    await resetDatabaseTables(database);
  });

  afterAll(async () => {
    if (redis.isOpen) await redis.quit();
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  function useKeys(environment: KeyEnvironment): DataKeyring {
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    return loadApiConfig().auth.admin.totpKeyring;
  }

  function adminAuth(environment: KeyEnvironment): AdminAuthService {
    useKeys(environment);
    return new AdminAuthService(clients);
  }

  function rewrap(
    environment: KeyEnvironment,
    mode: "apply" | "check" = "apply",
    extra: Partial<AdminTotpRewrapOptions> = {},
  ) {
    return rewrapAdminTotp({
      database: database.client,
      keyring: useKeys(environment),
      mode,
      ...extra,
    });
  }

  async function seedAdmin(
    totp: string | null,
    status: "ACTIVE" | "INVITED" = "ACTIVE",
  ): Promise<{ adminId: string; email: string }> {
    const adminId = randomUUID();
    const email = `${adminId}@totp-rotation.example`;
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Rotation Admin','SUPER_ADMIN',$3,1,$4,$5,$6,$6,0)`,
      [adminId, email, status, totp !== null, totp, NOW],
    );
    await database.client.query(
      `INSERT INTO admin_credentials
         (admin_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [adminId, await hashPassword(PASSWORD, config.auth.argon2), NOW],
    );
    return { adminId, email };
  }

  async function seedInvitation(
    adminId: string,
    creatorId: string,
    totp: string,
    consumed = false,
  ): Promise<string> {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO admin_invitations
         (id,admin_id,token_hash,totp_secret_encrypted,created_by_admin_id,created_at,expires_at,
          consumed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id,
        adminId,
        randomBytes(32).toString("hex"),
        totp,
        creatorId,
        NOW,
        new Date(NOW.getTime() + 72 * 3_600_000),
        consumed ? NOW : null,
      ],
    );
    return id;
  }

  async function storedValue(table: TotpTable, id: string): Promise<string | null> {
    const result = await database.client.query<{ value: string | null }>(
      `SELECT totp_secret_encrypted AS value FROM ${table} WHERE id=$1`,
      [id],
    );
    return result.rows[0]?.value ?? null;
  }

  async function signIn(service: AdminAuthService, email: string, secret: string) {
    const challenge = await service.login({ email, password: PASSWORD });
    const code = await generate({ secret });
    return service.verifySecondFactor(challenge.preauthCredential, { code });
  }

  it("an admin enrolled under the old key signs in after rotation, and login writes nothing", async () => {
    const secret = generateSecret();
    const legacy = legacyValue(secret, OLD_KEY);
    const enrolled = await seedAdmin(legacy);

    const session = await signIn(adminAuth(ROTATED), enrolled.email, secret);

    expect(session.accessToken).toEqual(expect.any(String));
    expect(await storedValue("admin_identities", enrolled.adminId)).toBe(legacy);
  });

  it("the job rewraps admin and invitation rows once, audits each and signs nobody out", async () => {
    const legacySecret = generateSecret();
    const prefixedSecret = generateSecret();
    const invitedSecret = generateSecret();
    const oldRing = useKeys(BEFORE_ROTATION);
    const legacyAdmin = await seedAdmin(legacyValue(legacySecret, OLD_KEY));
    const prefixedAdmin = await seedAdmin(encryptTotpSecret(prefixedSecret, oldRing));
    const invited = await seedAdmin(null, "INVITED");
    const pendingInvitation = await seedInvitation(
      invited.adminId,
      legacyAdmin.adminId,
      encryptTotpSecret(invitedSecret, oldRing),
    );
    const consumedInvitation = await seedInvitation(
      prefixedAdmin.adminId,
      legacyAdmin.adminId,
      legacyValue(prefixedSecret, OLD_KEY),
      true,
    );
    expect(await storedValue("admin_identities", prefixedAdmin.adminId)).toMatch(/^v1:k1:/);
    const before = await signIn(adminAuth(BEFORE_ROTATION), legacyAdmin.email, legacySecret);
    const identityState = () =>
      database.client.query(
        `SELECT id,token_version,version,updated_at,two_factor_enabled,status
           FROM admin_identities ORDER BY id`,
        [],
      );
    const sessionState = () =>
      database.client.query(
        "SELECT id,token_version,version,revoked_at,expires_at FROM admin_sessions ORDER BY id",
        [],
      );
    const identitiesBefore = (await identityState()).rows;
    const sessionsBefore = (await sessionState()).rows;

    const result = await rewrap(ROTATED);

    expect(result).toMatchObject({
      status: "done",
      exitCode: 0,
      report: {
        mode: "apply",
        scanned: 4,
        rewrapped: 4,
        alreadyCurrent: 0,
        skippedConcurrent: 0,
        skippedBusy: 0,
        undecryptable: 0,
        undecryptableRows: [],
      },
    });
    const retiredRing = useKeys(OLD_KEY_RETIRED);
    for (const [table, id, secret] of [
      ["admin_identities", legacyAdmin.adminId, legacySecret],
      ["admin_identities", prefixedAdmin.adminId, prefixedSecret],
      ["admin_invitations", pendingInvitation, invitedSecret],
      ["admin_invitations", consumedInvitation, prefixedSecret],
    ] as const) {
      const value = await storedValue(table, id);
      expect(value, `${table} ${id}`).toMatch(/^v1:k2:/);
      expect(decryptTotpSecret(value!, retiredRing)).toBe(secret);
    }
    const events = await database.client.query<{
      principal_type: string;
      principal_id: string;
      success: boolean;
      metadata: Record<string, unknown>;
    }>(
      `SELECT principal_type,principal_id,success,metadata FROM security_events
        WHERE event_type='ADMIN_TOTP_KEY_REWRAPPED' ORDER BY metadata->>'source',principal_id`,
      [],
    );
    expect(events.rows).toHaveLength(4);
    expect(events.rows.map((row) => [row.metadata["source"], row.principal_id]).sort()).toEqual(
      [
        ["admin_identities", legacyAdmin.adminId],
        ["admin_identities", prefixedAdmin.adminId],
        ["admin_invitations", invited.adminId],
        ["admin_invitations", prefixedAdmin.adminId],
      ].sort(),
    );
    for (const row of events.rows) {
      expect(row).toMatchObject({ principal_type: "ADMIN", success: true });
      expect(Object.keys(row.metadata).sort()).toEqual(["fromKeyId", "source", "toKeyId"]);
      expect(row.metadata["toKeyId"]).toBe("k2");
      expect(["legacy", "k1"]).toContain(row.metadata["fromKeyId"]);
    }
    expect((await identityState()).rows).toEqual(identitiesBefore);
    expect((await sessionState()).rows).toEqual(sessionsBefore);

    // The session issued before the job is still valid, and the same authenticator still works.
    const rotatedAuth = adminAuth(ROTATED);
    await expect(rotatedAuth.authenticate(before.accessToken)).resolves.toMatchObject({
      subjectId: legacyAdmin.adminId,
    });
    await expect(signIn(rotatedAuth, legacyAdmin.email, legacySecret)).resolves.toMatchObject({
      accessToken: SIGNED_IN,
    });

    await expect(rewrap(ROTATED)).resolves.toMatchObject({
      exitCode: 0,
      report: { scanned: 0, rewrapped: 0 },
    });
    await expect(rewrap(ROTATED, "check")).resolves.toMatchObject({
      status: "done",
      exitCode: 0,
      report: {
        mode: "check",
        scanned: 4,
        alreadyCurrent: 4,
        notCurrent: 0,
        undecryptable: 0,
        byKeyId: { admin_identities: { k2: 2 }, admin_invitations: { k2: 2 } },
      },
    });

    // With the old key removed, both admins still sign in.
    const retiredAuth = adminAuth(OLD_KEY_RETIRED);
    await expect(signIn(retiredAuth, legacyAdmin.email, legacySecret)).resolves.toMatchObject({
      accessToken: SIGNED_IN,
    });
    await expect(signIn(retiredAuth, prefixedAdmin.email, prefixedSecret)).resolves.toMatchObject({
      accessToken: SIGNED_IN,
    });
  });

  it("a row under an unknown key id is left untouched and reported; the rest are rewrapped", async () => {
    const orphanValue = encryptTotpSecret(generateSecret(), {
      current: { id: "k9", keyBase64: randomBytes(32).toString("base64") },
      previous: [],
    });
    const orphan = await seedAdmin(orphanValue);
    const healthy = await seedAdmin(legacyValue(generateSecret(), OLD_KEY));
    const output: string[] = [];

    const exitCode = await runAdminTotpRewrapCommand([], {
      database: database.client,
      keyring: useKeys(ROTATED),
      write: (line) => output.push(line),
    });

    expect(exitCode).toBe(1);
    expect(output).toHaveLength(1);
    const report = JSON.parse(output[0]!) as Record<string, unknown>;
    expect(report).toMatchObject({
      event: "ADMIN_TOTP_REWRAP",
      mode: "apply",
      rewrapped: 1,
      undecryptable: 1,
      undecryptableRows: [{ table: "admin_identities", id: orphan.adminId, keyId: "k9" }],
    });
    expect(output[0]).not.toContain(orphanValue);
    expect(output[0]).not.toContain(OLD_KEY);
    expect(output[0]).not.toContain(NEW_KEY);
    expect(await storedValue("admin_identities", orphan.adminId)).toBe(orphanValue);
    expect(await storedValue("admin_identities", healthy.adminId)).toMatch(/^v1:k2:/);
    const events = await database.client.query<{ principal_id: string }>(
      "SELECT principal_id FROM security_events WHERE event_type='ADMIN_TOTP_KEY_REWRAPPED'",
      [],
    );
    expect(events.rows.map((row) => row.principal_id)).toEqual([healthy.adminId]);

    const checkOutput: string[] = [];
    await expect(
      runAdminTotpRewrapCommand(["--check"], {
        database: database.client,
        keyring: useKeys(ROTATED),
        write: (line) => checkOutput.push(line),
      }),
    ).resolves.toBe(1);
    expect(JSON.parse(checkOutput[0]!)).toMatchObject({
      mode: "check",
      undecryptable: 1,
      byKeyId: { admin_identities: { k2: 1, k9: 1 }, admin_invitations: {} },
    });
  });

  it("a second concurrent run is busy (exit 2) and touches nothing", async () => {
    const first = await seedAdmin(legacyValue(generateSecret(), OLD_KEY));
    const second = await seedAdmin(legacyValue(generateSecret(), OLD_KEY));
    let concurrent: Awaited<ReturnType<typeof rewrapAdminTotp>> | undefined;

    const result = await rewrap(ROTATED, "apply", {
      hooks: {
        beforeRow: async () => {
          concurrent ??= await rewrap(ROTATED);
        },
      },
    });

    expect(concurrent).toEqual({ status: "busy", exitCode: 2 });
    expect(result).toMatchObject({ exitCode: 0, report: { rewrapped: 2 } });

    // A lock held elsewhere: busy before anything is read or written.
    const unchanged = legacyValue(generateSecret(), OLD_KEY);
    await database.client.query(
      "UPDATE admin_identities SET totp_secret_encrypted=$2 WHERE id=$1",
      [first.adminId, unchanged],
    );
    const holder = await database.client.pool.connect();
    try {
      await holder.query("SELECT pg_advisory_lock(hashtextextended($1,0))", [LOCK_NAME]);
      const warnings: string[] = [];
      await expect(
        runAdminTotpRewrapCommand([], {
          database: database.client,
          keyring: useKeys(ROTATED),
          write: () => undefined,
          warn: (line) => warnings.push(line),
        }),
      ).resolves.toBe(2);
      expect(warnings).toEqual(["ADMIN_TOTP_REWRAP_BUSY: another run holds the lock"]);
      expect(await storedValue("admin_identities", first.adminId)).toBe(unchanged);
      await holder.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [LOCK_NAME]);
    } finally {
      holder.release();
    }
    expect(await storedValue("admin_identities", second.adminId)).toMatch(/^v1:k2:/);
  });

  it("a value changed after it was listed is skipped, then rewrapped by the next run", async () => {
    const secret = generateSecret();
    const admin = await seedAdmin(legacyValue(secret, OLD_KEY));
    const replacement = legacyValue(secret, OLD_KEY);

    const result = await rewrap(ROTATED, "apply", {
      hooks: {
        beforeRow: async () => {
          await database.client.query(
            "UPDATE admin_identities SET totp_secret_encrypted=$2 WHERE id=$1",
            [admin.adminId, replacement],
          );
        },
      },
    });

    expect(result).toMatchObject({ exitCode: 0, report: { rewrapped: 0, skippedConcurrent: 1 } });
    expect(await storedValue("admin_identities", admin.adminId)).toBe(replacement);
    await expect(rewrap(ROTATED)).resolves.toMatchObject({ report: { rewrapped: 1 } });
    expect(
      decryptTotpSecret((await storedValue("admin_identities", admin.adminId))!, useKeys(ROTATED)),
    ).toBe(secret);
  });

  it("an invitation started under the old key resumes and completes under the new ring", async () => {
    const actor = await seedAdmin(null);
    useKeys(BEFORE_ROTATION);
    const before = new AdminGovernanceService(clients, delivery);
    const created = await before.createAdmin(
      {
        actorId: actor.adminId,
        actorRole: "SUPER_ADMIN",
        sessionId: randomUUID(),
        requestId: "s15-invite",
        correlationId: null,
      },
      {
        email: "rotation-invitee@example.test",
        displayName: "Rotation Invitee",
        role: "ADMIN",
        permissions: ["TRADER_360_READ"],
        reason: "Rotation rehearsal coverage",
      },
    );
    const token = deliveries.at(-1)?.secret;
    expect(token).toEqual(expect.any(String));
    const started = await before.setupInvitation({ token: token! });
    const invitation = await database.client.query<{ id: string; value: string }>(
      "SELECT id,totp_secret_encrypted AS value FROM admin_invitations WHERE admin_id=$1",
      [created.adminId],
    );
    expect(invitation.rows[0]?.value).toMatch(/^v1:k1:/);

    useKeys(ROTATED);
    const after = new AdminGovernanceService(clients, delivery);
    await expect(after.setupInvitation({ token: token! })).resolves.toMatchObject({
      totpSecret: started.totpSecret,
    });
    await after.completeInvitation({
      token: token!,
      password: PASSWORD,
      totpCode: await generate({ secret: started.totpSecret }),
    });

    const identity = await database.client.query<{ status: string; value: string }>(
      "SELECT status,totp_secret_encrypted AS value FROM admin_identities WHERE id=$1",
      [created.adminId],
    );
    expect(identity.rows[0]).toMatchObject({ status: "ACTIVE", value: invitation.rows[0]?.value });
    await expect(
      signIn(adminAuth(ROTATED), "rotation-invitee@example.test", started.totpSecret),
    ).resolves.toMatchObject({ accessToken: SIGNED_IN });
  });
});
