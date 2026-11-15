import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createClient } from "redis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import type { RealtimeRevocationService } from "../../platform/security/realtime-revocation.service.js";
import {
  rateLimitFingerprint,
  RedisSecurityCoordinator,
} from "../../platform/security/redis-security.js";
import { TraderPayoutApiController } from "../payouts/presentation/payout-api.controller.js";
import {
  DrizzleCompetitionPrizePayoutService,
  DrizzleUniversalPayoutService,
} from "../payouts/infrastructure/index.js";
import type * as AuthShared from "./shared/index.js";
import { hashPassword, randomSecret, secretHash, verifyPassword } from "./shared/index.js";
import { TraderAuthService } from "./trader/index.js";

vi.mock("./shared/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof AuthShared>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword) };
});

const PASSWORD = "payout-fixture-password";
const config = loadApiConfig();
const redis = createClient({ url: "redis://127.0.0.1:6380" });

describe("payout password re-entry security", () => {
  let database: IsolatedTestDatabase;
  let auth: TraderAuthService;
  let clients: RuntimeClients;
  let hash: string;
  let nextDisplayNumber = 1;
  let app: INestApplication;
  let baseUrl: string;
  let httpUser: string;
  const keys = new Set<string>();
  const ordinaryRequest = vi.fn(() => Promise.resolve({ accepted: true }));
  const competitionRequest = vi.fn(() => Promise.resolve({ accepted: true }));

  function budgetKeys(userId: string, ip: string): string[] {
    const values = [
      `rate:trader:payout-password:user:${rateLimitFingerprint(userId)}`,
      `rate:trader:payout-password:ip:${rateLimitFingerprint(ip)}`,
    ];
    values.forEach((key) => keys.add(key));
    return values;
  }

  async function user(): Promise<string> {
    const id = randomUUID();
    const now = new Date();
    await database.client.query(
      `INSERT INTO users (id,display_number,email_normalized,email_original,status,token_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,$3,'ACTIVE',1,$4,$4,0)`,
      [id, nextDisplayNumber++, `${id}@example.test`, now],
    );
    await database.client.query(
      `INSERT INTO trader_credentials (user_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [id, hash, now],
    );
    return id;
  }

  function attempt(userId: string, ip: string, password = "incorrect") {
    budgetKeys(userId, ip);
    return auth.verifyPasswordReentry(userId, password, { ip, sessionId: randomUUID() });
  }

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    await redis.connect();
    hash = await hashPassword(PASSWORD, config.auth.argon2);
    clients = {
      database: database.client,
      readinessDatabase: database.client,
      redis,
      connect: async () => {},
      onApplicationShutdown: async () => {},
    };
    auth = new TraderAuthService(clients, { prepare: () => "unused-fixture" });
    // Vitest transpilation does not emit the constructor metadata emitted by
    // the API's production TypeScript build.
    Reflect.defineMetadata(
      "design:paramtypes",
      [DrizzleUniversalPayoutService, DrizzleCompetitionPrizePayoutService, TraderAuthService],
      TraderPayoutApiController,
    );
    vi.spyOn(auth, "authenticate").mockImplementation(() =>
      Promise.resolve({
        subjectId: httpUser,
        sessionId: randomUUID(),
        surface: "TRADER",
        role: "TRADER",
        tokenVersion: 1n,
      }),
    );
    @Module({
      controllers: [TraderPayoutApiController],
      providers: [
        { provide: TraderAuthService, useValue: auth },
        { provide: DrizzleUniversalPayoutService, useValue: { request: ordinaryRequest } },
        {
          provide: DrizzleCompetitionPrizePayoutService,
          useValue: { request: competitionRequest },
        },
      ],
    })
    class PayoutFixtureModule {}
    app = await NestFactory.create(PayoutFixtureModule, { logger: false });
    app.useGlobalFilters(new ApiErrorFilter());
    // Mirror the explicit no-proxy configuration and prove spoofed forwarding
    // headers cannot select the address used by the controller.
    const express = app.getHttpAdapter().getInstance() as {
      set(name: string, value: boolean): void;
    };
    express.set("trust proxy", false);
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  }, 30_000);

  beforeEach(() => {
    vi.mocked(verifyPassword).mockClear();
    ordinaryRequest.mockClear();
    competitionRequest.mockClear();
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    if (redis.isOpen) {
      if (keys.size > 0) await redis.del([...keys]);
      await redis.quit();
    }
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  it("allows five failures per user across IPs and blocks before Argon2 with durable safe audit", async () => {
    const id = await user();
    for (let index = 1; index <= 5; index++)
      expect(await attempt(id, `192.0.2.${index}`)).toBe(false);
    await expect(attempt(id, "192.0.2.6")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(verifyPassword).toHaveBeenCalledTimes(5);
    const events = await database.client.query(
      "SELECT event_type,success,metadata FROM security_events WHERE principal_id=$1 ORDER BY created_at",
      [id],
    );
    expect(events.rows).toHaveLength(6);
    expect(
      events.rows.filter((row) => row["event_type"] === "PAYOUT_PASSWORD_REENTRY_FAILED"),
    ).toHaveLength(5);
    expect(events.rows[5]).toMatchObject({
      event_type: "PAYOUT_PASSWORD_REENTRY_DENIED",
      success: false,
      metadata: {},
    });
    expect(JSON.stringify(events.rows)).not.toContain(PASSWORD);
    expect(JSON.stringify(events.rows)).not.toContain("incorrect");
  });

  it("limits the IP independently across different users", async () => {
    const ip = "192.0.2.20";
    for (let index = 0; index < 5; index++) expect(await attempt(await user(), ip)).toBe(false);
    await expect(attempt(await user(), ip)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(verifyPassword).toHaveBeenCalledTimes(5);
  });

  it("atomically bounds concurrent verifications from independent service instances", async () => {
    const id = await user();
    const ip = "192.0.2.21";
    budgetKeys(id, ip);
    const second = new TraderAuthService(clients, { prepare: () => "unused-fixture" });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 20 }, (_, index) =>
        (index % 2 === 0 ? auth : second).verifyPasswordReentry(id, "incorrect", {
          ip,
          sessionId: randomUUID(),
        }),
      ),
    );
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(5);
    expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(15);
    for (const result of outcomes)
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({ code: "RATE_LIMITED" });
    expect(verifyPassword).toHaveBeenCalledTimes(5);
  });

  it("successful attempts release only their own slot and never reset earlier failures", async () => {
    const id = await user();
    const ip = "192.0.2.22";
    for (let index = 0; index < 4; index++) expect(await attempt(id, ip)).toBe(false);
    for (let index = 0; index < 7; index++) expect(await attempt(id, ip, PASSWORD)).toBe(true);
    expect(await attempt(id, ip)).toBe(false);
    await expect(attempt(id, ip, PASSWORD)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const audit = await database.client.query(
      "SELECT success,metadata FROM security_events WHERE principal_id=$1 AND event_type='PAYOUT_PASSWORD_REENTRY_SUCCEEDED'",
      [id],
    );
    expect(audit.rows).toHaveLength(7);
    expect(
      audit.rows.every(
        (row) => row["success"] === true && JSON.stringify(row["metadata"]) === "{}",
      ),
    ).toBe(true);
  });

  it("expires a 15-minute failure window using authoritative Redis time", async () => {
    const id = await user();
    const ip = "192.0.2.23";
    for (let index = 0; index < 5; index++) await attempt(id, ip);
    await expect(attempt(id, ip)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const now = await redis.sendCommand(["TIME"]);
    if (!Array.isArray(now)) throw new Error("Invalid Redis test clock");
    for (const key of budgetKeys(id, ip)) {
      const members = await redis.zRange(key, 0, -1);
      await redis.zAdd(
        key,
        members.map((value) => ({ score: Number(now[0]) - 901, value })),
      );
    }
    expect(await attempt(id, ip)).toBe(false);
    expect(verifyPassword).toHaveBeenCalledTimes(6);
  });

  it("canonicalizes IPv6 forms and IPv4 mapped addresses into one IP budget", async () => {
    const ip = "2001:db8::5";
    for (let index = 0; index < 5; index++) await attempt(await user(), ip);
    const id = await user();
    budgetKeys(id, ip);
    await expect(attempt(id, "2001:0db8:0000:0000:0000:0000:0000:0005")).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    for (let index = 0; index < 5; index++) await attempt(await user(), "192.0.2.24");
    await expect(attempt(await user(), "::ffff:192.0.2.24")).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("fails closed before Argon2 on missing IP and Redis errors, and audits denial", async () => {
    const id = await user();
    await expect(
      auth.verifyPasswordReentry(id, PASSWORD, { ip: undefined, sessionId: randomUUID() }),
    ).rejects.toMatchObject({ code: "SECURITY_COORDINATION_UNAVAILABLE" });
    const spy = vi.spyOn(redis, "eval").mockRejectedValueOnce(new Error("coordinator unavailable"));
    await expect(attempt(id, "192.0.2.25", PASSWORD)).rejects.toMatchObject({
      code: "SECURITY_COORDINATION_UNAVAILABLE",
    });
    spy.mockRestore();
    expect(verifyPassword).not.toHaveBeenCalled();
    const audit = await database.client.query(
      "SELECT event_type FROM security_events WHERE principal_id=$1",
      [id],
    );
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows.every((row) => row["event_type"] === "PAYOUT_PASSWORD_REENTRY_DENIED")).toBe(
      true,
    );
  });

  it("fails closed after successful verification if Redis settlement fails", async () => {
    const id = await user();
    const spy = vi
      .spyOn(RedisSecurityCoordinator.prototype, "releaseSuccessfulPasswordAttempt")
      .mockRejectedValueOnce(new Error("coordinator unavailable"));
    await expect(attempt(id, "192.0.2.26", PASSWORD)).rejects.toThrow("coordinator unavailable");
    spy.mockRestore();
    expect(await redis.zCard(budgetKeys(id, "192.0.2.26")[0]!)).toBe(1);
  });

  it("does not accept a successful password without a durable audit", async () => {
    const id = await user();
    const query = database.client.query.bind(database.client);
    const failing = new TraderAuthService(
      {
        ...clients,
        connect: clients.connect.bind(clients),
        onApplicationShutdown: clients.onApplicationShutdown.bind(clients),
        database: {
          ...database.client,
          query: async (sql, parameters) => {
            if (sql.includes("INSERT INTO security_events")) throw new Error("audit unavailable");
            return query(sql, parameters);
          },
        },
      },
      { prepare: () => "unused-fixture" },
    );
    budgetKeys(id, "192.0.2.27");
    await expect(
      failing.verifyPasswordReentry(id, PASSWORD, { ip: "192.0.2.27", sessionId: randomUUID() }),
    ).rejects.toThrow("audit unavailable");
    expect(await redis.zCard(budgetKeys(id, "192.0.2.27")[0]!)).toBe(1);
  });

  it("returns actual HTTP 429 on both payout routes and ignores spoofed X-Forwarded-For", async () => {
    httpUser = await user();
    for (let index = 0; index < 5; index++) await attempt(httpUser, "127.0.0.1");
    const callsBefore = vi.mocked(verifyPassword).mock.calls.length;
    for (const route of ["/payouts", "/payouts/competition-prizes"]) {
      const response = await fetch(`${baseUrl}${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "payout-fixture",
          origin: config.corsAllowedOrigins[0]!,
          "x-csrf-token": "fixture-csrf-token-at-least-32-characters",
          cookie: `pf_trader_access=fixture; ${config.cookies.csrfCookieName}=fixture-csrf-token-at-least-32-characters`,
          "x-forwarded-for": "203.0.113.200",
        },
        body: JSON.stringify({
          ...(route.endsWith("competition-prizes")
            ? { awardId: randomUUID() }
            : { fundedAccountId: randomUUID(), requestedAmount: "100.00000000" }),
          password: PASSWORD,
          destination: {
            asset: "BTC",
            network: "bitcoin",
            wallet: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
            confirmWallet: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
          },
        }),
      });
      expect(response.status).toBe(429);
      expect(await response.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    }
    expect(verifyPassword).toHaveBeenCalledTimes(callsBefore);
    expect(ordinaryRequest).not.toHaveBeenCalled();
    expect(competitionRequest).not.toHaveBeenCalled();
  });

  it("notifies password reset only after committed user-wide invalidation", async () => {
    const id = await user();
    const token = randomSecret();
    await database.client.query(
      "INSERT INTO password_reset_tokens (id,user_id,token_hash,created_at,expires_at) VALUES ($1,$2,$3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+interval '1 hour')",
      [randomUUID(), id, secretHash(token)],
    );
    const revoke = vi.fn(async (input: { userId: string; sessionId?: string }) => {
      expect(input).toEqual({ userId: id });
      const evidence = await database.client.query(
        "SELECT token_version,(SELECT consumed_at IS NOT NULL FROM password_reset_tokens WHERE token_hash=$2) AS consumed FROM users WHERE id=$1",
        [id, secretHash(token)],
      );
      expect(evidence.rows[0]).toMatchObject({ token_version: "2", consumed: true });
    });
    const service = new TraderAuthService(clients, { prepare: () => "unused-fixture" }, {
      revoke,
    } as unknown as RealtimeRevocationService);
    expect(
      await service.resetPassword({ token, password: PASSWORD, passwordConfirmation: PASSWORD }),
    ).toEqual({ reset: true });
    expect(revoke).toHaveBeenCalledTimes(1);
    await expect(
      service.resetPassword({ token, password: PASSWORD, passwordConfirmation: PASSWORD }),
    ).rejects.toMatchObject({ code: "PASSWORD_RESET_TOKEN_INVALID" });
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("does not notify or change password on a rolled-back reset", async () => {
    const id = await user();
    const token = randomSecret();
    await database.client.query(
      "INSERT INTO password_reset_tokens (id,user_id,token_hash,created_at,expires_at) VALUES ($1,$2,$3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+interval '1 hour')",
      [randomUUID(), id, secretHash(token)],
    );
    // A database trigger fails the audit inside the real reset transaction.
    await database.client.query(
      "CREATE FUNCTION reject_reset_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='PASSWORD_RESET' THEN RAISE EXCEPTION 'fixture audit failure'; END IF; RETURN NEW; END $$",
      [],
    );
    await database.client.query(
      "CREATE TRIGGER reject_reset_audit BEFORE INSERT ON security_events FOR EACH ROW EXECUTE FUNCTION reject_reset_audit()",
      [],
    );
    const revoke = vi.fn(() => Promise.resolve());
    const service = new TraderAuthService(clients, { prepare: () => "unused-fixture" }, {
      revoke,
    } as unknown as RealtimeRevocationService);
    try {
      await expect(
        service.resetPassword({
          token,
          password: "replacement-fixture-password",
          passwordConfirmation: "replacement-fixture-password",
        }),
      ).rejects.toThrow("fixture audit failure");
      expect(revoke).not.toHaveBeenCalled();
      const evidence = await database.client.query(
        "SELECT password_hash,(SELECT token_version FROM users WHERE id=$1) AS token_version,(SELECT consumed_at FROM password_reset_tokens WHERE token_hash=$2) AS consumed FROM trader_credentials WHERE user_id=$1",
        [id, secretHash(token)],
      );
      expect(evidence.rows[0]).toMatchObject({
        password_hash: hash,
        token_version: "1",
        consumed: null,
      });
    } finally {
      await database.client.query("DROP TRIGGER reject_reset_audit ON security_events", []);
      await database.client.query("DROP FUNCTION reject_reset_audit()", []);
    }
  });

  it("notifies genuine refresh reuse after its family revocation commits, preserving unrelated sessions", async () => {
    const id = await user();
    await database.client.query(
      "UPDATE users SET email_verified_at=CURRENT_TIMESTAMP WHERE id=$1",
      [id],
    );
    const revoke = vi.fn(async (input: { userId: string; sessionId?: string }) => {
      expect(input.userId).toBe(id);
      const evidence = await database.client.query(
        "SELECT revoked_at,revoke_reason FROM trader_sessions WHERE id=$1",
        [input.sessionId],
      );
      expect(evidence.rows[0]?.["revoked_at"]).toBeInstanceOf(Date);
      expect(evidence.rows[0]?.["revoke_reason"]).toBe("REFRESH_REUSE");
    });
    const service = new TraderAuthService(clients, { prepare: () => "unused-fixture" }, {
      revoke,
    } as unknown as RealtimeRevocationService);
    const first = await service.login({ email: `${id}@example.test`, password: PASSWORD });
    const unrelated = await service.login({ email: `${id}@example.test`, password: PASSWORD });
    const principal = await service.authenticate(first.accessToken);
    await service.refresh(first.refreshCredential);
    await expect(service.refresh(first.refreshCredential)).rejects.toMatchObject({
      code: "REFRESH_REUSE_DETECTED",
    });
    expect(revoke).toHaveBeenCalledExactlyOnceWith({ userId: id, sessionId: principal.sessionId });
    expect((await service.authenticate(unrelated.accessToken)).subjectId).toBe(id);
  });
});
