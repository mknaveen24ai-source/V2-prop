import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { generate, generateSecret } from "otplib";
import { createClient } from "redis";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { RedisSecurityCoordinator } from "../../platform/security/redis-security.js";
import { AdminAuthService } from "./admin/index.js";
import {
  encryptTotpSecret,
  decodeRefreshCredential,
  encodeRefreshCredential,
  hashPassword,
  randomSecret,
  secretHash,
  verifyPassword,
  type AuthTokenDeliveryMessage,
  type AuthTokenDeliveryPort,
} from "./shared/index.js";
import { TraderAuthService, type RegisterInput } from "./trader/index.js";
import { ProfileNameCodec } from "../users/application/profile-name.js";
import { SupportAuthService } from "./support/index.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "new correct horse battery staple";
const NOW = new Date("2026-08-31T12:00:00.000Z");

const REGISTER_INPUT = Object.freeze({
  firstName: "Ada",
  lastName: "Lovelace",
  email: "Ada@Example.test",
  country: "gb",
  password: PASSWORD,
  passwordConfirmation: PASSWORD,
  acceptTerms: true,
  acceptPrivacy: true,
  acceptRiskDisclosure: true,
  acceptMarketing: false,
}) satisfies RegisterInput;

describe("Trader, Admin and Support authentication persistence", () => {
  let testDatabase: IsolatedTestDatabase;
  let clients: RuntimeClients;
  let trader: TraderAuthService;
  let admin: AdminAuthService;
  let support: SupportAuthService;
  let nextTraderDisplayNumber = 1;
  const deliveredTokens: AuthTokenDeliveryMessage[] = [];
  const tokenDelivery: AuthTokenDeliveryPort = {
    prepare(message): string {
      deliveredTokens.push(message);
      return "encrypted-fixture-message";
    },
  };
  const config = loadApiConfig();
  const redis = createClient({ url: config.redis.url });

  beforeAll(async () => {
    const databaseConfig = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(databaseConfig),
      migrationsFolder,
    });
    await redis.connect();
    clients = {
      database: testDatabase.client,
      readinessDatabase: testDatabase.client,
      redis,
      connect: () => Promise.resolve(),
      onApplicationShutdown: () => Promise.resolve(),
    };
    trader = new TraderAuthService(clients, tokenDelivery);
    admin = new AdminAuthService(clients);
    support = new SupportAuthService(clients);
  }, 30_000);

  afterEach(async () => {
    await resetDatabaseTables(testDatabase);
    nextTraderDisplayNumber = 1;
    deliveredTokens.length = 0;
  });

  afterAll(async () => {
    if (redis.isOpen) await redis.quit();
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  async function seedDisplayCounter(): Promise<void> {
    await testDatabase.client.query(
      "INSERT INTO display_id_counters (namespace,next_value,updated_at) VALUES ('USER',1,$1) ON CONFLICT (namespace) DO NOTHING",
      [NOW],
    );
  }

  async function seedTrader(input?: {
    readonly email?: string;
    readonly status?: "ACTIVE" | "SUSPENDED" | "DEACTIVATED";
    readonly verified?: boolean;
  }): Promise<string> {
    const userId = randomUUID();
    const email = input?.email ?? `${userId}@example.test`;
    const passwordHash = await hashPassword(PASSWORD, config.auth.argon2);
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,email_verified_at,status,
          token_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,$3,$4,$5,1,$6,$6,0)`,
      [
        userId,
        nextTraderDisplayNumber++,
        email.toLowerCase(),
        input?.verified === false ? null : NOW,
        input?.status ?? "ACTIVE",
        NOW,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO trader_credentials
         (user_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [userId, passwordHash, NOW],
    );
    return userId;
  }

  async function seedAdmin(recoveryCode?: string): Promise<{
    readonly adminId: string;
    readonly email: string;
    readonly secret: string;
  }> {
    const adminId = randomUUID();
    const email = `${adminId}@admin.example.test`;
    const secret = generateSecret();
    const passwordHash = await hashPassword(PASSWORD, config.auth.argon2);
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Test Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$4,$4,0)`,
      [adminId, email, encryptTotpSecret(secret, config.auth.admin.totpEncryptionKey), NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO admin_credentials
         (admin_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [adminId, passwordHash, NOW],
    );
    if (recoveryCode !== undefined) {
      await testDatabase.client.query(
        `INSERT INTO admin_totp_recovery_codes (id,admin_id,code_hash,created_at)
         VALUES ($1,$2,$3,$4)`,
        [randomUUID(), adminId, secretHash(recoveryCode), NOW],
      );
    }
    return Object.freeze({ adminId, email, secret });
  }

  async function createAdminSession() {
    const seeded = await seedAdmin();
    const challenge = await admin.login({ email: seeded.email, password: PASSWORD });
    const code = await generate({ secret: seeded.secret });
    const session = await admin.verifySecondFactor(challenge.preauthCredential, { code });
    const principal = await admin.authenticate(session.accessToken);
    return Object.freeze({ ...seeded, session, principal });
  }

  async function seedSupport(input?: {
    readonly status?: "ACTIVE" | "SUSPENDED" | "DEACTIVATED";
    readonly permissions?: readonly string[];
  }) {
    const supportAgentId = randomUUID();
    const email = `${supportAgentId}@support.example.test`;
    const passwordHash = await hashPassword(PASSWORD, config.auth.argon2);
    await testDatabase.client.query(
      `INSERT INTO support_agents
         (id,email_normalized,email_original,display_name,status,token_version,
          created_at,updated_at,version)
       VALUES ($1,$2,$2,'Test Support',$3,1,$4,$4,0)`,
      [supportAgentId, email, input?.status ?? "ACTIVE", NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO support_credentials
         (support_agent_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [supportAgentId, passwordHash, NOW],
    );
    for (const permission of input?.permissions ?? []) {
      await testDatabase.client.query(
        `INSERT INTO support_agent_permissions
           (support_agent_id,permission_key,granted_at) VALUES ($1,$2,$3)`,
        [supportAgentId, permission, NOW],
      );
    }
    return Object.freeze({ supportAgentId, email });
  }

  async function waitForBlockedRefreshes(
    sessionTable: "trader_sessions" | "admin_sessions" | "support_sessions",
  ): Promise<void> {
    const queryFragment = `%FROM ${sessionTable} session%`;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const blocked = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*) AS count
           FROM pg_stat_activity
          WHERE datname=current_database()
            AND pid<>pg_backend_pid()
            AND state='active'
            AND wait_event_type='Lock'
            AND query LIKE $1`,
        [queryFragment],
      );
      if (blocked.rows[0]?.count === "2") return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Two ${sessionTable} refresh attempts did not reach the row lock`);
  }

  async function runConcurrentRefreshes<Result>(
    sessionTable: "trader_sessions" | "admin_sessions" | "support_sessions",
    sessionId: string,
    refresh: () => Promise<Result>,
  ): Promise<PromiseSettledResult<Result>[]> {
    const blocker = await testDatabase.client.pool.connect();
    let attempts: readonly Promise<Result>[] = [];
    let committed = false;
    try {
      await blocker.query("BEGIN");
      await blocker.query(`SELECT id FROM ${sessionTable} WHERE id=$1 FOR UPDATE`, [sessionId]);
      attempts = [refresh(), refresh()];
      await waitForBlockedRefreshes(sessionTable);
      await blocker.query("COMMIT");
      committed = true;
      return await Promise.allSettled(attempts);
    } catch (error: unknown) {
      if (!committed) await blocker.query("ROLLBACK").catch(() => undefined);
      await Promise.allSettled(attempts);
      throw error;
    } finally {
      blocker.release();
    }
  }

  it("registers atomically with normalized email, Argon2id, consents, token hash, and outbox", async () => {
    await seedDisplayCounter();

    await expect(trader.register(REGISTER_INPUT)).resolves.toEqual({ accepted: true });
    const saved = await testDatabase.client.query<{
      email_normalized: string;
      country_code: string;
      password_hash: string;
      token_hash: string;
      payload: unknown;
    }>(
      `SELECT users.email_normalized,profile.country_code,credential.password_hash,
              token.token_hash,outbox.payload
         FROM users
         JOIN trader_profiles profile ON profile.user_id=users.id
         JOIN trader_credentials credential ON credential.user_id=users.id
         JOIN email_verification_tokens token ON token.user_id=users.id
         JOIN outbox_messages outbox ON outbox.aggregate_id=users.id`,
      [],
    );
    const row = saved.rows[0];
    expect(row).toBeDefined();
    expect(row?.email_normalized).toBe("ada@example.test");
    expect(row?.country_code).toBe("GB");
    expect(row?.password_hash).toMatch(/^\$argon2id\$/);
    expect(row?.password_hash).not.toContain(PASSWORD);
    expect(row?.token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(row?.payload)).not.toContain(PASSWORD);
    expect(deliveredTokens).toHaveLength(1);
    expect(deliveredTokens[0]).toMatchObject({
      kind: "EMAIL_VERIFICATION",
      recipientEmail: "ada@example.test",
    });
    expect(secretHash(deliveredTokens[0]?.secret ?? "")).toBe(row?.token_hash);
    expect(JSON.stringify(row?.payload)).not.toContain(deliveredTokens[0]?.secret ?? "missing");
  });

  it("DB-02: sign-up stores the names as KYC-keyring ciphertext, both search hashes, and plaintext", async () => {
    await seedDisplayCounter();
    await trader.register({ ...REGISTER_INPUT, firstName: "Zoë", lastName: "Ünal" });
    const saved = await testDatabase.client.query<{
      first_name: string;
      last_name: string;
      first_name_encrypted: string | null;
      last_name_encrypted: string | null;
      first_name_search_hmac: string | null;
      last_name_search_hmac: string | null;
    }>(
      `SELECT first_name,last_name,first_name_encrypted,last_name_encrypted,
              first_name_search_hmac,last_name_search_hmac FROM trader_profiles`,
      [],
    );
    expect(saved.rows).toHaveLength(1);
    const row = saved.rows[0]!;
    const names = new ProfileNameCodec(loadApiConfig().dataProtection);
    const kid = loadApiConfig().dataProtection.kyc.keyring.current.id;
    // Plaintext (still written for rollback) and ciphertext hold the same value.
    expect(row.first_name).toBe("Zoë");
    expect(row.last_name).toBe("Ünal");
    expect(row.first_name_encrypted).toMatch(new RegExp(`^v1:${kid}:`));
    expect(row.last_name_encrypted).toMatch(new RegExp(`^v1:${kid}:`));
    expect(row.first_name_encrypted).not.toContain("Zo");
    expect(names.decrypt(row.first_name_encrypted!)).toBe(row.first_name);
    expect(names.decrypt(row.last_name_encrypted!)).toBe(row.last_name);
    expect(row.first_name_search_hmac).toBe(names.searchHash("zoë"));
    expect(row.last_name_search_hmac).toBe(names.searchHash("ÜNAL"));
  });

  async function publishDocument(type: string, version: string, content: string): Promise<string> {
    const id = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO policy_documents
         (id,document_type,version,title,content,content_sha256,published_at,effective_at,created_at)
       VALUES ($1,$2,$3,$4,$5,encode(sha256(convert_to($5::text,'UTF8')),'hex'),$6,$6,$6)`,
      [id, type, version, `${type} ${version}`, content, NOW],
    );
    return id;
  }

  const accountCounts = async () =>
    (
      await testDatabase.client.query<Record<string, string>>(
        `SELECT (SELECT COUNT(*) FROM users) AS users,
                (SELECT COUNT(*) FROM trader_profiles) AS profiles,
                (SELECT COUNT(*) FROM outbox_messages) AS outbox,
                (SELECT COUNT(*) FROM policy_acceptances) AS acceptances`,
        [],
      )
    ).rows[0];

  it.each(["US", "cu", "IR", "KP", "SY", "MM", "ru", "BY"])(
    "F-03: refuses a restricted declared country (%s) before creating anything",
    async (country) => {
      await seedDisplayCounter();
      await expect(trader.register({ ...REGISTER_INPUT, country })).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
        message: "This service is not available for your location.",
      });
      expect(await accountCounts()).toEqual({
        users: "0",
        profiles: "0",
        outbox: "0",
        acceptances: "0",
      });
      expect(deliveredTokens).toHaveLength(0);
    },
  );

  it("F-03: refuses a restricted country even for an email that already exists, and keeps Ukraine allowed", async () => {
    await seedDisplayCounter();
    await trader.register(REGISTER_INPUT);
    await expect(trader.register({ ...REGISTER_INPUT, country: "KP" })).rejects.toMatchObject({
      code: "JURISDICTION_RESTRICTED",
    });
    await expect(
      trader.register({ ...REGISTER_INPUT, email: "kyiv@example.test", country: "UA" }),
    ).resolves.toEqual({ accepted: true });
  });

  it("F-03 (D-43): refuses a restricted IP country only when a resolver answers", async () => {
    await seedDisplayCounter();
    const withGeo = new TraderAuthService(clients, tokenDelivery, undefined, {
      countryOf: (ip) => Promise.resolve(ip === "203.0.113.9" ? "KP" : "GB"),
    });
    await expect(
      withGeo.register(REGISTER_INPUT, { ip: "203.0.113.9", userAgent: "geo-test" }),
    ).rejects.toMatchObject({ code: "JURISDICTION_RESTRICTED" });
    expect((await accountCounts())?.["users"]).toBe("0");
    // An allowed IP country registers; with no resolver wired (default) the same address cannot block.
    await expect(
      withGeo.register(REGISTER_INPUT, { ip: "198.51.100.7", userAgent: "geo-test" }),
    ).resolves.toEqual({ accepted: true });
    await expect(
      trader.register(
        { ...REGISTER_INPUT, email: "other@example.test" },
        { ip: "203.0.113.9", userAgent: "geo-test" },
      ),
    ).resolves.toEqual({ accepted: true });
  });

  it("L-03: records which version and hash of Terms, Privacy and Risk Disclosure were accepted, with IP and user agent", async () => {
    await seedDisplayCounter();
    const terms = await publishDocument("TERMS", "2026-10", "Terms wording");
    await publishDocument("PRIVACY", "2026-10", "Privacy wording");
    await publishDocument("RISK_DISCLOSURE", "2026-10", "Risk wording");
    await publishDocument("REFUND", "2026-10", "Refund wording");
    await trader.register(REGISTER_INPUT, { ip: "203.0.113.20", userAgent: "register-agent/1.0" });
    const rows = await testDatabase.client.query<{
      document_type: string;
      version: string;
      context: string;
      ip: string | null;
      user_agent: string | null;
      matches_document: boolean;
    }>(
      `SELECT a.document_type,a.version,a.context,host(a.ip) AS ip,a.user_agent,
              (a.content_sha256 = encode(sha256(convert_to(d.content,'UTF8')),'hex') AND d.id=a.document_id) AS matches_document
         FROM policy_acceptances a JOIN policy_documents d ON d.id=a.document_id
        ORDER BY a.document_type`,
      [],
    );
    // Refund is accepted at checkout (D-49), not at registration.
    expect(rows.rows).toEqual(
      ["PRIVACY", "RISK_DISCLOSURE", "TERMS"].map((document_type) => ({
        document_type,
        version: "2026-10",
        context: "REGISTER",
        ip: "203.0.113.20",
        user_agent: "register-agent/1.0",
        matches_document: true,
      })),
    );
    expect(terms).toBeDefined();
  });

  it("L-03: records no acceptance rows while no policy version is published, and none for a duplicate sign-up", async () => {
    await seedDisplayCounter();
    await trader.register(REGISTER_INPUT, { ip: "203.0.113.20", userAgent: "agent" });
    expect((await accountCounts())?.["acceptances"]).toBe("0");
    await publishDocument("TERMS", "2026-10", "Terms wording");
    await trader.register(
      { ...REGISTER_INPUT, email: "  ADA@example.TEST " },
      { ip: "203.0.113.21" },
    );
    expect((await accountCounts())?.["acceptances"]).toBe("0");
  });

  it("serializes duplicate normalized-email registration so only one account is created", async () => {
    await seedDisplayCounter();
    const duplicate = { ...REGISTER_INPUT, email: "  ADA@example.TEST " };
    const outcomes = await Promise.allSettled([
      trader.register(REGISTER_INPUT),
      trader.register(duplicate),
    ]);

    // S-11: the losing request is indistinguishable from the winner to the caller.
    expect(outcomes).toEqual([
      { status: "fulfilled", value: { accepted: true } },
      { status: "fulfilled", value: { accepted: true } },
    ]);
    const users = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM users",
      [],
    );
    expect(users.rows[0]?.count).toBe("1");
  });

  it("S-11: answers an existing email like a new sign-up and notifies the owner once per hour", async () => {
    await seedDisplayCounter();
    const timed = async (input: RegisterInput) => {
      const started = performance.now();
      const result = await trader.register(input);
      return { result, milliseconds: performance.now() - started };
    };
    const fresh = await timed(REGISTER_INPUT);
    const existing = await timed({ ...REGISTER_INPUT, email: "  ADA@example.TEST " });
    expect(existing.result).toEqual(fresh.result);
    const counts = await testDatabase.client.query<Record<string, string>>(
      `SELECT (SELECT COUNT(*) FROM users) AS users,
              (SELECT COUNT(*) FROM trader_credentials) AS credentials,
              (SELECT COUNT(*) FROM email_verification_tokens) AS tokens,
              (SELECT COUNT(*) FROM outbox_messages WHERE event_type='TraderRegistrationAttempted') AS notices`,
      [],
    );
    expect(counts.rows[0]).toEqual({ users: "1", credentials: "1", tokens: "1", notices: "1" });
    expect(deliveredTokens.map((message) => message.kind)).toEqual([
      "EMAIL_VERIFICATION",
      "ACCOUNT_EXISTS",
    ]);
    expect(deliveredTokens[1]).toMatchObject({
      recipientEmail: "ada@example.test",
      secret: "",
    });
    const notice = await testDatabase.client.query<{ aggregate_id: string; payload: unknown }>(
      "SELECT aggregate_id::text,payload FROM outbox_messages WHERE event_type='TraderRegistrationAttempted'",
      [],
    );
    const owner = await testDatabase.client.query<{ id: string }>("SELECT id::text FROM users", []);
    expect(notice.rows[0]?.aggregate_id).toBe(owner.rows[0]?.id);
    expect(JSON.stringify(notice.rows[0]?.payload)).not.toContain(PASSWORD);

    // Repeated attempts inside the hour never email-bomb the owner, and still look identical.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(trader.register(REGISTER_INPUT)).resolves.toEqual({ accepted: true });
    }
    const notices = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM outbox_messages WHERE event_type='TraderRegistrationAttempted'",
      [],
    );
    expect(notices.rows[0]?.count).toBe("1");

    // Both paths pay for the same Argon2id hash first, so timing does not reveal the account.
    const durations = { fresh: [] as number[], existing: [] as number[] };
    for (let index = 0; index < 3; index += 1) {
      durations.fresh.push(
        (await timed({ ...REGISTER_INPUT, email: `timing-${index}@example.test` })).milliseconds,
      );
      durations.existing.push((await timed(REGISTER_INPUT)).milliseconds);
    }
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[1]!;
    const ratio = median(durations.existing) / median(durations.fresh);
    expect(ratio).toBeGreaterThan(1 / 3);
    expect(ratio).toBeLessThan(3);
  });

  it("S-07: keeps independent per-IP and per-account windows for abuse-prone mutations", async () => {
    const { maxAttempts, ipMaxAttempts } = config.auth.rateLimit;
    const run = randomUUID();
    const limited = { code: "RATE_LIMITED" };
    // Per account: rotating the client IP never resets the account's budget.
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      await trader.rateLimitRequest("forgot-password", `198.51.100.${attempt}`, `${run}@a.test`);
    }
    await expect(
      trader.rateLimitRequest("forgot-password", "198.51.100.250", `${run}@a.test`),
    ).rejects.toMatchObject(limited);
    // Per IP: rotating the email never resets the address's budget.
    const ip = `203.0.113.${Math.floor(Math.random() * 200)}-${run}`;
    for (let attempt = 0; attempt < ipMaxAttempts; attempt += 1) {
      await trader.rateLimitRequest("register", ip, `${run}-${attempt}@b.test`);
    }
    await expect(
      trader.rateLimitRequest("register", ip, `${run}-fresh@b.test`),
    ).rejects.toMatchObject(limited);
    await expect(trader.rateLimitRequest("verify-email", ip)).resolves.toBeUndefined();
    // Namespaces are independent; IP-only limits (verify-email, reset-password) trip on IP.
    for (let attempt = 1; attempt < ipMaxAttempts; attempt += 1) {
      await trader.rateLimitRequest("verify-email", ip);
    }
    await expect(trader.rateLimitRequest("verify-email", ip)).rejects.toMatchObject(limited);
    expect(maxAttempts).toBeLessThan(ipMaxAttempts);
  });

  it("atomically verifies email once and supersedes prior tokens on resend", async () => {
    const userId = await seedTrader({ email: "verify@example.test", verified: false });
    const firstSecret = "v".repeat(43);
    await testDatabase.client.query(
      `INSERT INTO email_verification_tokens
         (id,user_id,token_hash,created_at,expires_at)
       VALUES ($1,$2,$3,$4,$5)`,
      [randomUUID(), userId, secretHash(firstSecret), NOW, new Date(Date.now() + 60_000)],
    );

    await expect(trader.verifyEmail(firstSecret)).resolves.toEqual({ verified: true });
    await expect(trader.verifyEmail(firstSecret)).rejects.toMatchObject({
      code: "VERIFICATION_TOKEN_INVALID",
    });

    await testDatabase.client.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
      userId,
    ]);
    const oldTokenId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO email_verification_tokens
         (id,user_id,token_hash,created_at,expires_at)
       VALUES ($1,$2,$3,$4,$5)`,
      [oldTokenId, userId, secretHash("old".repeat(15)), NOW, new Date(Date.now() + 60_000)],
    );
    await expect(trader.resendVerification("VERIFY@example.test")).resolves.toEqual({
      accepted: true,
    });
    const old = await testDatabase.client.query<{ superseded_at: Date | null }>(
      "SELECT superseded_at FROM email_verification_tokens WHERE id=$1",
      [oldTokenId],
    );
    expect(old.rows[0]?.superseded_at).toBeInstanceOf(Date);
  });

  it("keeps forgot-password enumeration-safe and reset single-use while revoking sessions", async () => {
    const userId = await seedTrader({ email: "reset@example.test" });
    await expect(trader.forgotPassword("missing@example.test")).resolves.toEqual({
      accepted: true,
    });
    await expect(trader.forgotPassword("RESET@example.test")).resolves.toEqual({ accepted: true });

    const login = await trader.login({ email: "reset@example.test", password: PASSWORD });
    const resetSecret = "r".repeat(43);
    await testDatabase.client.query(
      `INSERT INTO password_reset_tokens (id,user_id,token_hash,created_at,expires_at)
       VALUES ($1,$2,$3,$4,$5)`,
      [randomUUID(), userId, secretHash(resetSecret), NOW, new Date(Date.now() + 60_000)],
    );
    await expect(
      trader.resetPassword({
        token: resetSecret,
        password: NEW_PASSWORD,
        passwordConfirmation: NEW_PASSWORD,
      }),
    ).resolves.toEqual({ reset: true });
    await expect(
      trader.resetPassword({
        token: resetSecret,
        password: NEW_PASSWORD,
        passwordConfirmation: NEW_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "PASSWORD_RESET_TOKEN_INVALID" });
    await expect(trader.authenticate(login.accessToken)).rejects.toMatchObject({
      code: "SESSION_INVALID",
    });
    const credential = await testDatabase.client.query<{ password_hash: string }>(
      "SELECT password_hash FROM trader_credentials WHERE user_id=$1",
      [userId],
    );
    await expect(
      verifyPassword(credential.rows[0]?.password_hash ?? "", NEW_PASSWORD),
    ).resolves.toBe(true);
  });

  it.each(["SUSPENDED", "DEACTIVATED"] as const)(
    "denies %s Traders with the same generic login error",
    async (status) => {
      const email = `${status.toLowerCase()}@example.test`;
      await seedTrader({ email, status });
      await expect(trader.login({ email, password: PASSWORD })).rejects.toMatchObject({
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password",
      });
    },
  );

  it("orders Trader refresh generations without letting a concurrent loser revoke the winner", async () => {
    const firstUserId = await seedTrader({ email: "first@example.test" });
    const first = await trader.login({ email: "first@example.test", password: PASSWORD });
    const principal = await trader.authenticate(first.accessToken);
    await expect(trader.listSessions(principal)).resolves.toHaveLength(1);

    const sameUserSession = await trader.login({
      email: "first@example.test",
      password: PASSWORD,
    });

    const unrelatedUserId = await seedTrader({ email: "unrelated@example.test" });
    const unrelated = await trader.login({ email: "unrelated@example.test", password: PASSWORD });
    const unrelatedAdmin = await createAdminSession();
    const parsed = decodeRefreshCredential(first.refreshCredential);
    await expect(
      trader.refresh(encodeRefreshCredential(parsed.sessionId, randomSecret())),
    ).rejects.toMatchObject({ code: "REFRESH_INVALID" });

    const attempts = await runConcurrentRefreshes("trader_sessions", parsed.sessionId, () =>
      trader.refresh(first.refreshCredential),
    );
    expect(attempts.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const winner = attempts.find((outcome) => outcome.status === "fulfilled");
    if (winner?.status !== "fulfilled") throw new Error("Trader refresh winner missing");

    const afterConcurrency = await testDatabase.client.query<{
      revoked_at: Date | null;
      replay_events: string;
    }>(
      `SELECT session.revoked_at,
              (SELECT COUNT(*) FROM security_events
                WHERE principal_type='TRADER' AND principal_id=$2
                  AND event_type='REFRESH_REUSE_DETECTED' AND success=false)::text AS replay_events
         FROM trader_sessions session WHERE session.id=$1`,
      [parsed.sessionId, firstUserId],
    );
    expect(afterConcurrency.rows[0]).toEqual({ revoked_at: null, replay_events: "0" });

    const nextWinner = await trader.refresh(winner.value.refreshCredential);
    await expect(trader.authenticate(nextWinner.accessToken)).resolves.toMatchObject({
      subjectId: firstUserId,
    });

    await expect(trader.refresh(first.refreshCredential)).rejects.toMatchObject({
      code: "REFRESH_INVALID",
    });
    const thirdWinner = await trader.refresh(nextWinner.refreshCredential);
    const boundedEvidence = await testDatabase.client.query<{
      previous_refresh_secret_hash: string | null;
      previous_refresh_rotated_at: Date | null;
      rotation_counter: string;
      revoked_at: Date | null;
    }>(
      `SELECT previous_refresh_secret_hash,previous_refresh_rotated_at,
              rotation_counter::text,revoked_at
         FROM trader_sessions WHERE id=$1`,
      [parsed.sessionId],
    );
    expect(boundedEvidence.rows[0]).toEqual({
      previous_refresh_secret_hash: secretHash(
        decodeRefreshCredential(nextWinner.refreshCredential).secret,
      ),
      previous_refresh_rotated_at: boundedEvidence.rows[0]?.previous_refresh_rotated_at,
      rotation_counter: "3",
      revoked_at: null,
    });
    expect(boundedEvidence.rows[0]?.previous_refresh_rotated_at).toBeInstanceOf(Date);

    await expect(trader.refresh(nextWinner.refreshCredential)).rejects.toMatchObject({
      code: "REFRESH_REUSE_DETECTED",
    });
    await expect(trader.refresh(thirdWinner.refreshCredential)).rejects.toMatchObject({
      code: "REFRESH_INVALID",
    });
    const replayEvents = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM security_events
        WHERE principal_type='TRADER' AND principal_id=$1
          AND event_type='REFRESH_REUSE_DETECTED' AND success=false`,
      [firstUserId],
    );
    expect(replayEvents.rows[0]?.count).toBe("1");
    await expect(trader.refresh(sameUserSession.refreshCredential)).resolves.toHaveProperty(
      "refreshCredential",
    );
    await expect(trader.refresh(unrelated.refreshCredential)).resolves.toHaveProperty(
      "refreshCredential",
    );
    await expect(admin.refresh(unrelatedAdmin.session.refreshCredential)).resolves.toHaveProperty(
      "refreshCredential",
    );
    expect(firstUserId).not.toBe(unrelatedUserId);

    const secondUserId = await seedTrader({ email: "second@example.test" });
    const foreignSession = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO trader_sessions
         (id,user_id,refresh_family_id,refresh_secret_hash,token_version,created_at,last_active_at,expires_at)
       VALUES ($1,$2,$3,$4,1,$5,$5,$6)`,
      [
        foreignSession,
        secondUserId,
        randomUUID(),
        secretHash("foreign".repeat(8)),
        NOW,
        new Date(Date.now() + 60_000),
      ],
    );
    await trader.revokeSession(principal, foreignSession);
    const foreign = await testDatabase.client.query<{ revoked_at: Date | null }>(
      "SELECT revoked_at FROM trader_sessions WHERE id=$1 AND user_id=$2",
      [foreignSession, secondUserId],
    );
    expect(foreign.rows[0]?.revoked_at).toBeNull();
    expect(firstUserId).not.toBe(secondUserId);
  });

  it("invalidates Trader sessions on revocation, expiry, token-version change, logout, and logout-all", async () => {
    const userId = await seedTrader({ email: "sessions@example.test" });
    const first = await trader.login({ email: "sessions@example.test", password: PASSWORD });
    const firstPrincipal = await trader.authenticate(first.accessToken);
    await trader.logout(firstPrincipal);
    await expect(trader.authenticate(first.accessToken)).rejects.toMatchObject({
      code: "SESSION_INVALID",
    });

    const second = await trader.login({ email: "sessions@example.test", password: PASSWORD });
    await testDatabase.client.query("UPDATE trader_sessions SET expires_at=$2 WHERE id=$1", [
      (await trader.authenticate(second.accessToken)).sessionId,
      new Date(Date.now() - 1000),
    ]);
    await expect(trader.authenticate(second.accessToken)).rejects.toMatchObject({
      code: "SESSION_INVALID",
    });

    const third = await trader.login({ email: "sessions@example.test", password: PASSWORD });
    const thirdPrincipal = await trader.authenticate(third.accessToken);
    await testDatabase.client.query("UPDATE users SET token_version=token_version+1 WHERE id=$1", [
      userId,
    ]);
    await expect(trader.authenticate(third.accessToken)).rejects.toMatchObject({
      code: "SESSION_INVALID",
    });
    await testDatabase.client.query("UPDATE users SET token_version=token_version-1 WHERE id=$1", [
      userId,
    ]);
    await trader.logoutAll(thirdPrincipal);
    await expect(trader.authenticate(third.accessToken)).rejects.toMatchObject({
      code: "SESSION_INVALID",
    });
  });

  it("F-01: records the login IP, device and user agent on the session and the success event only", async () => {
    const userId = await seedTrader({ email: "network@example.test" });
    await expect(
      trader.login(
        { email: "network@example.test", password: "wrong-password" },
        { ip: "198.51.100.7", userAgent: "Attacker/1.0" },
      ),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    const mapped = await trader.login(
      { email: "network@example.test", password: PASSWORD, deviceId: "device-123" },
      { ip: "::ffff:203.0.113.9", userAgent: `  Browser/1.0 ${"x".repeat(600)}` },
    );
    const unknown = await trader.login(
      { email: "network@example.test", password: PASSWORD },
      { ip: "not-an-ip", userAgent: "   " },
    );
    const sessions = await testDatabase.client.query<{
      id: string;
      device_id: string | null;
      created_ip: string | null;
      last_ip: string | null;
      user_agent: string | null;
    }>(
      `SELECT id,device_id,host(created_ip) AS created_ip,host(last_ip) AS last_ip,user_agent
         FROM trader_sessions WHERE user_id=$1`,
      [userId],
    );
    const mappedId = (await trader.authenticate(mapped.accessToken)).sessionId;
    const unknownId = (await trader.authenticate(unknown.accessToken)).sessionId;
    const byId = new Map(sessions.rows.map((row) => [row.id, row]));
    expect(byId.get(mappedId)).toMatchObject({
      device_id: "device-123",
      created_ip: "203.0.113.9",
      last_ip: "203.0.113.9",
    });
    expect(byId.get(mappedId)?.user_agent).toHaveLength(512);
    expect(byId.get(mappedId)?.user_agent?.startsWith("Browser/1.0 ")).toBe(true);
    expect(byId.get(unknownId)).toMatchObject({
      device_id: null,
      created_ip: null,
      last_ip: null,
      user_agent: null,
    });
    const events = await testDatabase.client.query<{
      event_type: string;
      session_id: string | null;
      ip: string | null;
      device_id: string | null;
      user_agent: string | null;
    }>(
      `SELECT event_type,session_id::text,host(ip) AS ip,device_id,user_agent
         FROM security_events WHERE principal_type='TRADER' AND principal_id=$1
        ORDER BY created_at,event_type`,
      [userId],
    );
    expect(events.rows.find((row) => row.event_type === "TRADER_LOGIN_FAILED")).toMatchObject({
      ip: null,
      device_id: null,
      user_agent: null,
    });
    const succeeded = events.rows.filter((row) => row.event_type === "TRADER_LOGIN_SUCCEEDED");
    expect(succeeded.find((row) => row.session_id === mappedId)).toMatchObject({
      ip: "203.0.113.9",
      device_id: "device-123",
    });
    expect(succeeded.find((row) => row.session_id === unknownId)).toMatchObject({
      ip: null,
      device_id: null,
      user_agent: null,
    });
  });

  it("creates no Admin session after password alone and rejects wrong or replayed second factor", async () => {
    const seeded = await seedAdmin();
    const challenge = await admin.login({ email: seeded.email, password: PASSWORD });
    const sessionsBefore = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM admin_sessions",
      [],
    );
    expect(sessionsBefore.rows[0]?.count).toBe("0");

    await expect(
      admin.verifySecondFactor(challenge.preauthCredential, { code: "000000" }),
    ).rejects.toMatchObject({ code: "ADMIN_SECOND_FACTOR_INVALID" });
    await expect(
      admin.verifySecondFactor(challenge.preauthCredential, { code: "000000" }),
    ).rejects.toMatchObject({ code: "ADMIN_PREAUTH_INVALID" });

    const expired = await admin.login({ email: seeded.email, password: PASSWORD });
    await redis.set(
      `admin:preauth:${secretHash(expired.preauthCredential)}`,
      JSON.stringify({
        sub: seeded.adminId,
        purpose: "ADMIN_2FA",
        jti: randomUUID(),
        iat: 0,
        exp: 0,
        aud: `${config.auth.admin.audience}-2fa`,
      }),
      { EX: 60 },
    );
    await expect(
      admin.verifySecondFactor(expired.preauthCredential, { code: "000000" }),
    ).rejects.toMatchObject({ code: "ADMIN_PREAUTH_INVALID" });
  });

  it("creates an Admin session only after valid TOTP and rejects Trader JWTs", async () => {
    const seeded = await seedAdmin();
    const challenge = await admin.login({ email: seeded.email, password: PASSWORD });
    const code = await generate({ secret: seeded.secret });
    const session = await admin.verifySecondFactor(challenge.preauthCredential, { code });

    await expect(admin.authenticate(session.accessToken)).resolves.toMatchObject({
      surface: "ADMIN",
      role: "SUPER_ADMIN",
    });
    await expect(
      admin.verifySecondFactor(challenge.preauthCredential, { code }),
    ).rejects.toMatchObject({ code: "ADMIN_PREAUTH_INVALID" });

    await seedTrader({ email: "surface@example.test" });
    const traderSession = await trader.login({ email: "surface@example.test", password: PASSWORD });
    await expect(admin.authenticate(traderSession.accessToken)).rejects.toThrow();
  });

  it("consumes a recovery code once under concurrency", async () => {
    const recoveryCode = "high-entropy-recovery-code-001";
    const seeded = await seedAdmin(recoveryCode);
    const [first, second] = await Promise.all([
      admin.login({ email: seeded.email, password: PASSWORD }),
      admin.login({ email: seeded.email, password: PASSWORD }),
    ]);
    const outcomes = await Promise.allSettled([
      admin.verifySecondFactor(first.preauthCredential, { recoveryCode }),
      admin.verifySecondFactor(second.preauthCredential, { recoveryCode }),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const used = await testDatabase.client.query<{ used_at: Date | null }>(
      "SELECT used_at FROM admin_totp_recovery_codes WHERE admin_id=$1",
      [seeded.adminId],
    );
    expect(used.rows[0]?.used_at).toBeInstanceOf(Date);
  });

  it("fails Admin preauth closed when Redis coordination is unavailable", async () => {
    const seeded = await seedAdmin();
    const unavailable = new AdminAuthService({
      database: testDatabase.client,
      redis: {
        set: () => Promise.reject(new Error("redis unavailable")),
      },
      connect: () => Promise.resolve(),
      onApplicationShutdown: () => Promise.resolve(),
    } as unknown as RuntimeClients);

    await expect(
      unavailable.login({ email: seeded.email, password: PASSWORD }),
    ).rejects.toMatchObject({ code: "SECURITY_COORDINATION_UNAVAILABLE" });
  });

  it("atomically creates, increments, and repairs Redis rate-limit TTLs", async () => {
    const coordinator = new RedisSecurityCoordinator(redis);
    const key = `rate:test:${randomUUID()}`;
    const missingTtlKey = `rate:test:${randomUUID()}`;
    try {
      await expect(coordinator.increment(key, 60)).resolves.toEqual({
        count: 1,
        ttlSeconds: 60,
      });
      await expect(coordinator.increment(key, 60)).resolves.toMatchObject({ count: 2 });
      expect(await redis.ttl(key)).toBeGreaterThan(0);

      await redis.set(missingTtlKey, "3");
      expect(await redis.ttl(missingTtlKey)).toBe(-1);
      await expect(coordinator.increment(missingTtlKey, 60)).resolves.toEqual({
        count: 4,
        ttlSeconds: 60,
      });
      expect(await redis.ttl(missingTtlKey)).toBeGreaterThan(0);
    } finally {
      await redis.del([key, missingTtlKey]);
    }
  });

  it("orders Admin refresh generations without letting a concurrent loser revoke the winner", async () => {
    const created = await createAdminSession();
    const sameAdminChallenge = await admin.login({ email: created.email, password: PASSWORD });
    const sameAdminSession = await admin.verifySecondFactor(sameAdminChallenge.preauthCredential, {
      code: await generate({ secret: created.secret }),
    });
    const unrelated = await createAdminSession();
    await seedTrader({ email: "admin-isolation@example.test" });
    const unrelatedTrader = await trader.login({
      email: "admin-isolation@example.test",
      password: PASSWORD,
    });
    const parsed = decodeRefreshCredential(created.session.refreshCredential);
    await expect(
      admin.refresh(encodeRefreshCredential(parsed.sessionId, randomSecret())),
    ).rejects.toMatchObject({ code: "ADMIN_REFRESH_INVALID" });
    const attempts = await runConcurrentRefreshes("admin_sessions", parsed.sessionId, () =>
      admin.refresh(created.session.refreshCredential),
    );
    expect(attempts.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const winner = attempts.find((outcome) => outcome.status === "fulfilled");
    if (winner?.status !== "fulfilled") throw new Error("Admin refresh winner missing");

    const afterConcurrency = await testDatabase.client.query<{
      revoked_at: Date | null;
      replay_events: string;
    }>(
      `SELECT session.revoked_at,
              (SELECT COUNT(*) FROM security_events
                WHERE principal_type='ADMIN' AND principal_id=$2
                  AND event_type='ADMIN_REFRESH_REUSE_DETECTED' AND success=false)::text
                AS replay_events
         FROM admin_sessions session WHERE session.id=$1`,
      [parsed.sessionId, created.adminId],
    );
    expect(afterConcurrency.rows[0]).toEqual({ revoked_at: null, replay_events: "0" });

    const nextWinner = await admin.refresh(winner.value.refreshCredential);
    await expect(admin.authenticate(nextWinner.accessToken)).resolves.toMatchObject({
      subjectId: created.adminId,
    });

    await expect(admin.refresh(created.session.refreshCredential)).rejects.toMatchObject({
      code: "ADMIN_REFRESH_INVALID",
    });
    const thirdWinner = await admin.refresh(nextWinner.refreshCredential);
    const boundedEvidence = await testDatabase.client.query<{
      previous_refresh_secret_hash: string | null;
      previous_refresh_rotated_at: Date | null;
      rotation_counter: string;
      revoked_at: Date | null;
    }>(
      `SELECT previous_refresh_secret_hash,previous_refresh_rotated_at,
              rotation_counter::text,revoked_at
         FROM admin_sessions WHERE id=$1`,
      [parsed.sessionId],
    );
    expect(boundedEvidence.rows[0]).toEqual({
      previous_refresh_secret_hash: secretHash(
        decodeRefreshCredential(nextWinner.refreshCredential).secret,
      ),
      previous_refresh_rotated_at: boundedEvidence.rows[0]?.previous_refresh_rotated_at,
      rotation_counter: "3",
      revoked_at: null,
    });
    expect(boundedEvidence.rows[0]?.previous_refresh_rotated_at).toBeInstanceOf(Date);

    await expect(admin.refresh(nextWinner.refreshCredential)).rejects.toMatchObject({
      code: "ADMIN_REFRESH_REUSE_DETECTED",
    });
    await expect(admin.refresh(thirdWinner.refreshCredential)).rejects.toMatchObject({
      code: "ADMIN_REFRESH_INVALID",
    });
    const replayEvents = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM security_events
        WHERE principal_type='ADMIN' AND principal_id=$1
          AND event_type='ADMIN_REFRESH_REUSE_DETECTED' AND success=false`,
      [created.adminId],
    );
    expect(replayEvents.rows[0]?.count).toBe("1");
    await expect(admin.refresh(sameAdminSession.refreshCredential)).resolves.toHaveProperty(
      "refreshCredential",
    );
    await expect(admin.refresh(unrelated.session.refreshCredential)).resolves.toHaveProperty(
      "refreshCredential",
    );
    await expect(trader.refresh(unrelatedTrader.refreshCredential)).resolves.toHaveProperty(
      "refreshCredential",
    );
  });

  it("enforces Admin idle, absolute, revoked, and token-version state", async () => {
    const next = await createAdminSession();
    await testDatabase.client.query("UPDATE admin_sessions SET idle_expires_at=$2 WHERE id=$1", [
      next.principal.sessionId,
      new Date(Date.now() - 1000),
    ]);
    await expect(admin.authenticate(next.session.accessToken)).rejects.toMatchObject({
      code: "ADMIN_SESSION_INVALID",
    });

    const absolute = await createAdminSession();
    await testDatabase.client.query("UPDATE admin_sessions SET expires_at=$2 WHERE id=$1", [
      absolute.principal.sessionId,
      new Date(Date.now() - 1000),
    ]);
    await expect(admin.authenticate(absolute.session.accessToken)).rejects.toMatchObject({
      code: "ADMIN_SESSION_INVALID",
    });

    const revoked = await createAdminSession();
    await admin.logout(revoked.principal);
    await expect(admin.authenticate(revoked.session.accessToken)).rejects.toMatchObject({
      code: "ADMIN_SESSION_INVALID",
    });

    const versioned = await createAdminSession();
    await testDatabase.client.query(
      "UPDATE admin_identities SET token_version=token_version+1 WHERE id=$1",
      [versioned.adminId],
    );
    await expect(admin.authenticate(versioned.session.accessToken)).rejects.toMatchObject({
      code: "ADMIN_SESSION_INVALID",
    });
  });

  it("issues scope/session/version-bound one-time Admin reauth proofs and fails closed", async () => {
    const created = await createAdminSession();
    const code = await generate({ secret: created.secret });
    await expect(
      admin.reauthenticate(created.principal, {
        password: "wrong password",
        totpCode: code,
        scope: "PAYOUT_PROVIDER_SEND",
      }),
    ).rejects.toMatchObject({ code: "ADMIN_REAUTH_INVALID" });
    await expect(
      admin.reauthenticate(created.principal, {
        password: PASSWORD,
        totpCode: "000000",
        scope: "PAYOUT_PROVIDER_SEND",
      }),
    ).rejects.toMatchObject({ code: "ADMIN_REAUTH_INVALID" });

    const crossScope = await admin.reauthenticate(created.principal, {
      password: PASSWORD,
      totpCode: code,
      scope: "PAYOUT_PROVIDER_SEND",
    });
    await expect(
      admin.consumeReauthProof(crossScope.proof, created.principal, "CERTIFICATE_REVOKE"),
    ).rejects.toMatchObject({ code: "ADMIN_REAUTH_PROOF_INVALID" });

    const valid = await admin.reauthenticate(created.principal, {
      password: PASSWORD,
      totpCode: code,
      scope: "PAYOUT_PROVIDER_SEND",
    });
    await expect(
      admin.consumeReauthProof(valid.proof, created.principal, "PAYOUT_PROVIDER_SEND"),
    ).resolves.toBeUndefined();

    const revoked = await admin.reauthenticate(created.principal, {
      password: PASSWORD,
      totpCode: code,
      scope: "PAYOUT_PROVIDER_SEND",
    });
    await admin.logout(created.principal);
    await expect(
      admin.consumeReauthProof(revoked.proof, created.principal, "PAYOUT_PROVIDER_SEND"),
    ).rejects.toMatchObject({ code: "ADMIN_REAUTH_PROOF_INVALID" });

    const redisFailureSession = await createAdminSession();
    const redisFailureCode = await generate({ secret: redisFailureSession.secret });
    const unavailable = new AdminAuthService({
      database: testDatabase.client,
      redis: { set: () => Promise.reject(new Error("redis unavailable")) },
      connect: () => Promise.resolve(),
      onApplicationShutdown: () => Promise.resolve(),
    } as unknown as RuntimeClients);
    await expect(
      unavailable.reauthenticate(redisFailureSession.principal, {
        password: PASSWORD,
        totpCode: redisFailureCode,
        scope: "PAYOUT_PROVIDER_SEND",
      }),
    ).rejects.toMatchObject({ code: "SECURITY_COORDINATION_UNAVAILABLE" });
  });

  it("keeps Admin logout-all isolated from Trader sessions", async () => {
    await seedTrader({ email: "isolated@example.test" });
    const traderSession = await trader.login({
      email: "isolated@example.test",
      password: PASSWORD,
    });
    const created = await createAdminSession();

    await admin.logoutAll(created.principal);
    await expect(admin.authenticate(created.session.accessToken)).rejects.toMatchObject({
      code: "ADMIN_SESSION_INVALID",
    });
    await expect(trader.authenticate(traderSession.accessToken)).resolves.toMatchObject({
      surface: "TRADER",
    });
  });

  it.each(["SUSPENDED", "DEACTIVATED"] as const)(
    "denies %s Support principals with a generic login error",
    async (status) => {
      const seeded = await seedSupport({ status });
      await expect(
        support.login({ email: seeded.email, password: PASSWORD }),
      ).rejects.toMatchObject({
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password",
      });
    },
  );

  it("creates a Support-only session and enforces default-deny assigned permissions", async () => {
    const seeded = await seedSupport({ permissions: ["ticket.read"] });
    const session = await support.login({
      email: seeded.email,
      password: PASSWORD,
      deviceId: "support-browser",
    });
    const principal = await support.authenticate(session.accessToken);

    expect(principal).toMatchObject({
      subjectId: seeded.supportAgentId,
      surface: "SUPPORT",
      role: "SUPPORT_AGENT",
    });
    await expect(support.authorize(principal, "ticket.read")).resolves.toBeUndefined();
    await expect(support.hasPermission(principal, "ticket.read")).resolves.toBe(true);
    await expect(support.hasPermission(principal, "context.user.read")).resolves.toBe(false);
    await expect(support.authorize(principal, "context.user.read")).rejects.toMatchObject({
      code: "SUPPORT_PERMISSION_DENIED",
    });
    await expect(support.authorize(principal, "ticket.resolve")).rejects.toMatchObject({
      code: "SUPPORT_PERMISSION_DENIED",
    });
    await expect(support.listSessions(principal)).resolves.toMatchObject([
      { current: true, deviceId: "support-browser" },
    ]);

    await expect(trader.authenticate(session.accessToken)).rejects.toThrow();
    await expect(admin.authenticate(session.accessToken)).rejects.toThrow();

    await seedTrader({ email: "support-surface-trader@example.test" });
    const traderSession = await trader.login({
      email: "support-surface-trader@example.test",
      password: PASSWORD,
    });
    await expect(support.authenticate(traderSession.accessToken)).rejects.toThrow();
    const adminSession = await createAdminSession();
    await expect(support.authenticate(adminSession.session.accessToken)).rejects.toThrow();
  });

  it("orders Support refresh generations and revokes only a genuine later replay", async () => {
    const seeded = await seedSupport();
    const first = await support.login({ email: seeded.email, password: PASSWORD });
    const parsed = decodeRefreshCredential(first.refreshCredential);

    await expect(
      support.refresh(encodeRefreshCredential(parsed.sessionId, randomSecret())),
    ).rejects.toMatchObject({ code: "SUPPORT_REFRESH_INVALID" });
    const beforeRace = await testDatabase.client.query<{ revoked_at: Date | null }>(
      "SELECT revoked_at FROM support_sessions WHERE id=$1",
      [parsed.sessionId],
    );
    expect(beforeRace.rows[0]?.revoked_at).toBeNull();

    const attempts = await runConcurrentRefreshes("support_sessions", parsed.sessionId, () =>
      support.refresh(first.refreshCredential),
    );
    expect(attempts.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const winner = attempts.find((outcome) => outcome.status === "fulfilled");
    if (winner?.status !== "fulfilled") throw new Error("Support refresh winner missing");

    const afterRace = await testDatabase.client.query<{
      revoked_at: Date | null;
      replay_events: string;
    }>(
      `SELECT session.revoked_at,
              (SELECT COUNT(*) FROM security_events
                WHERE principal_type='SUPPORT' AND principal_id=$2
                  AND event_type='SUPPORT_REFRESH_REUSE_DETECTED')::text AS replay_events
         FROM support_sessions session WHERE session.id=$1`,
      [parsed.sessionId, seeded.supportAgentId],
    );
    expect(afterRace.rows[0]).toEqual({ revoked_at: null, replay_events: "0" });

    const nextWinner = await support.refresh(winner.value.refreshCredential);
    await expect(support.authenticate(nextWinner.accessToken)).resolves.toMatchObject({
      subjectId: seeded.supportAgentId,
    });
    await expect(support.refresh(winner.value.refreshCredential)).rejects.toMatchObject({
      code: "SUPPORT_REFRESH_REUSE_DETECTED",
    });
    await expect(support.refresh(nextWinner.refreshCredential)).rejects.toMatchObject({
      code: "SUPPORT_REFRESH_INVALID",
    });
    const replay = await testDatabase.client.query<{ revoked_at: Date | null; count: string }>(
      `SELECT session.revoked_at,
              (SELECT COUNT(*) FROM security_events
                WHERE principal_type='SUPPORT' AND principal_id=$2
                  AND event_type='SUPPORT_REFRESH_REUSE_DETECTED')::text AS count
         FROM support_sessions session WHERE session.id=$1`,
      [parsed.sessionId, seeded.supportAgentId],
    );
    expect(replay.rows[0]?.revoked_at).toBeInstanceOf(Date);
    expect(replay.rows[0]?.count).toBe("1");
  });

  it("revokes Support sessions through logout, owned revoke, and logout-all", async () => {
    const seeded = await seedSupport();
    const first = await support.login({ email: seeded.email, password: PASSWORD });
    const second = await support.login({ email: seeded.email, password: PASSWORD });
    const firstPrincipal = await support.authenticate(first.accessToken);
    const secondPrincipal = await support.authenticate(second.accessToken);
    await support.revokeSession(firstPrincipal, secondPrincipal.sessionId);
    await expect(support.authenticate(second.accessToken)).rejects.toMatchObject({
      code: "SUPPORT_SESSION_INVALID",
    });
    await support.logout(firstPrincipal);
    await expect(support.authenticate(first.accessToken)).rejects.toMatchObject({
      code: "SUPPORT_SESSION_INVALID",
    });

    const third = await support.login({ email: seeded.email, password: PASSWORD });
    const thirdPrincipal = await support.authenticate(third.accessToken);
    await support.logoutAll(thirdPrincipal);
    await expect(support.authenticate(third.accessToken)).rejects.toMatchObject({
      code: "SUPPORT_SESSION_INVALID",
    });
  });
});
