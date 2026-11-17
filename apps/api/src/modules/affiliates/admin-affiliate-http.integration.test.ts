/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- HTTP response bodies are inspected as loose JSON */
/**
 * Admin affiliate configuration API over HTTP on a real PostgreSQL schema and Redis (design 6, 7.1:
 * V42 HTTP half, V43, V44 configuration half, V50 finance half). The real `AffiliateModule`
 * (its own test host: nothing registers it in the application, `RBS-INERT-1`) runs behind the real
 * `AdminAuthService`, the real audit interceptor and `ApiErrorFilter`.
 *
 * Nothing here sends funds: finance records transfer evidence only.
 */
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
  Global,
  Module,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import { APP_INTERCEPTOR, NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { withTransaction } from "@propfirm/database";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { generate, generateSecret } from "otplib";
import { createClient } from "redis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminAuditInterceptor } from "../../platform/audit/admin-audit.interceptor.js";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { RequestIdMiddleware } from "../../platform/http/request-id.middleware.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { AdminAuthService, type AdminReauthScope } from "../auth/admin/index.js";
import { encryptTotpSecret, hashPassword } from "../auth/shared/index.js";
import { AffiliateAttributionService } from "./affiliate-attribution-service.js";
import { AffiliateCommissionService } from "./affiliate-commission-service.js";
import { AffiliateModule } from "./affiliate.module.js";
import { AffiliateWithdrawalService } from "./affiliate-withdrawal-service.js";
import {
  openFactoryDatabase,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAffiliate,
} from "./affiliate-test-fixtures.js";

const PASSWORD = "correct horse battery staple";
const T0 = new Date("2026-11-03T12:00:00.000Z");
const WALLET = "TES1Awy1Y5pLgJinkACGC6YpEgbcAo4nQs";
const hex = (seed: string) => seed.repeat(64).slice(0, 64);

interface Seeded {
  readonly adminId: string;
  readonly token: string;
  readonly secret: string;
  readonly principal: Awaited<ReturnType<AdminAuthService["authenticate"]>>;
}

interface Reply {
  readonly status: number;
  readonly body: any;
  readonly requestId: string;
}

describe("admin affiliate HTTP surface", () => {
  let db: IsolatedTestDatabase;
  let app: INestApplication;
  let origin: string;
  let auth: AdminAuthService;
  let withdrawals: AffiliateWithdrawalService;
  let superAdmin: Seeded;
  let manager: Seeded;
  let reader: Seeded;
  let nobody: Seeded;
  let affiliate: SeededAffiliate;
  const config = loadApiConfig();
  const redis = createClient({ url: config.redis.url });
  const csrf = "c".repeat(32);

  async function seed(
    role: "ADMIN" | "SUPER_ADMIN",
    permissions: readonly string[],
    grantor?: string,
  ) {
    const adminId = randomUUID();
    const email = `${adminId}@affiliate-http.example.test`;
    const secret = generateSecret();
    await db.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Affiliate HTTP Admin',$3,'ACTIVE',1,true,$4,$5,$5,0)`,
      [adminId, email, role, encryptTotpSecret(secret, config.auth.admin.totpEncryptionKey), T0],
    );
    await db.client.query(
      `INSERT INTO admin_credentials (admin_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [adminId, await hashPassword(PASSWORD, config.auth.argon2), T0],
    );
    for (const permission of permissions)
      await db.client.query(
        `INSERT INTO admin_permissions(admin_id,permission_key,granted_at,granted_by_admin_id)
         VALUES ($1,$2,$3,$4)`,
        [adminId, permission, T0, grantor ?? adminId],
      );
    const challenge = await auth.login({ email, password: PASSWORD });
    const session = await auth.verifySecondFactor(challenge.preauthCredential, {
      code: await generate({ secret }),
    });
    return {
      adminId,
      token: session.accessToken,
      secret,
      principal: await auth.authenticate(session.accessToken),
    } satisfies Seeded;
  }

  async function proof(who: Seeded, scope: AdminReauthScope): Promise<string> {
    return (
      await auth.reauthenticate(who.principal, {
        password: PASSWORD,
        totpCode: await generate({ secret: who.secret }),
        scope,
      })
    ).proof;
  }

  async function call(
    method: "GET" | "POST" | "PUT" | "PATCH",
    path: string,
    options: {
      who?: Seeded | null;
      body?: unknown;
      key?: string | null;
      proof?: string;
      csrfHeader?: boolean;
    } = {},
  ): Promise<Reply> {
    const requestId = `affiliate-http-${randomUUID()}`;
    const who = options.who === undefined ? superAdmin : options.who;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      origin: config.corsAllowedOrigins[0]!,
      "x-request-id": requestId,
    };
    if (who !== null)
      headers["cookie"] =
        `${AUTH_COOKIES.ADMIN.access}=${who.token}; ${config.cookies.csrfCookieName}=${csrf}`;
    if (options.csrfHeader !== false) headers["x-csrf-token"] = csrf;
    if (options.key !== null && options.key !== undefined) headers["idempotency-key"] = options.key;
    if (options.proof !== undefined) headers["x-admin-reauth-proof"] = options.proof;
    const response = await fetch(`${origin}/api/v1/admin/${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    return { status: response.status, body: await response.json(), requestId };
  }

  const key = () => `key-${randomUUID()}`;

  async function auditRows(requestId: string) {
    return (
      await db.client.query<{
        id: string;
        action: string;
        actor_id: string;
        target_type: string;
        target_id: string | null;
        before: unknown;
        after: Record<string, unknown> | null;
      }>(
        `SELECT id,action,actor_id,target_type,target_id,before,after FROM admin_audit_events
          WHERE request_id=$1 AND right(action, 10) <> '_COMPLETED' ORDER BY occurred_at,id`,
        [requestId],
      )
    ).rows;
  }

  /** RV5-2: the outcome event written in the transaction that completes the idempotency key. */
  async function completedRows(requestId: string) {
    return (
      await db.client.query<{ action: string; after: Record<string, unknown> | null }>(
        `SELECT action,after FROM admin_audit_events
          WHERE request_id=$1 AND right(action, 10) = '_COMPLETED' ORDER BY occurred_at,id`,
        [requestId],
      )
    ).rows;
  }

  async function freshCode(label: string): Promise<SeededAffiliate> {
    return seedAffiliate(db, T0, `${label}${Math.floor(Math.random() * 1e6)}`);
  }

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T0);
    await redis.connect();
    const clients = {
      database: db.client,
      readinessDatabase: db.client,
      redis,
      connect: () => Promise.resolve(),
      onApplicationShutdown: () => Promise.resolve(),
    } as unknown as RuntimeClients;

    @Global()
    @Module({
      providers: [
        { provide: RuntimeClients, useValue: clients },
        { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor },
      ],
      exports: [RuntimeClients],
    })
    class ClientsFixture {}

    @Module({ imports: [ClientsFixture, AffiliateModule] })
    class AffiliateHttpHost implements NestModule {
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply(RequestIdMiddleware).forRoutes("*");
      }
    }

    app = await NestFactory.create(AffiliateHttpHost, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
    auth = app.get(AdminAuthService);
    withdrawals = app.get(AffiliateWithdrawalService);

    superAdmin = await seed("SUPER_ADMIN", []);
    manager = await seed(
      "ADMIN",
      [
        "AFFILIATES_READ",
        "AFFILIATE_COMMISSION_MANAGE",
        "AFFILIATE_DISCOUNT_MANAGE",
        "AFFILIATE_WITHDRAWALS_PROCESS",
      ],
      superAdmin.adminId,
    );
    reader = await seed("ADMIN", ["AFFILIATES_READ"], superAdmin.adminId);
    nobody = await seed("ADMIN", [], superAdmin.adminId);
    affiliate = await seedAffiliate(db, T0, "HTTPMAIN1");
  }, 120_000);

  afterAll(async () => {
    if (app !== undefined) await app.close();
    if (redis.isOpen) await redis.quit();
    await db?.close();
    await db?.destroy();
  });

  // ------------------------------------------------------------------ wiring and RBAC

  describe("authentication, permission and reauthentication", () => {
    it("resolves the real module wiring with the injected payout keyring", () => {
      expect(withdrawals).toBeInstanceOf(AffiliateWithdrawalService);
    });

    it("refuses an unauthenticated or CSRF-less request and enforces the permission catalog", async () => {
      expect((await call("GET", "affiliates", { who: null })).status).toBe(401);
      const noCsrf = await call("PUT", `affiliates/codes/${affiliate.codeId}/commission-settings`, {
        who: manager,
        body: { ratePct: "10", reason: "csrf check", expectedVersion: 0 },
        key: key(),
        csrfHeader: false,
      });
      expect(noCsrf.status).toBe(403);
      expect((await call("GET", "affiliates", { who: nobody })).body.error.code).toBe(
        "ADMIN_PERMISSION_DENIED",
      );
      expect((await call("GET", "affiliates", { who: reader })).status).toBe(200);
      const readOnlyWrite = await call(
        "PUT",
        `affiliates/codes/${affiliate.codeId}/commission-settings`,
        {
          who: reader,
          body: { ratePct: "10", reason: "reader cannot write", expectedVersion: 0 },
          key: key(),
          proof: await proof(reader, "AFFILIATE_COMMISSION_CHANGE"),
        },
      );
      expect(readOnlyWrite.status).toBe(403);
      expect(readOnlyWrite.body.error.code).toBe("ADMIN_PERMISSION_DENIED");
      expect((await auditRows(readOnlyWrite.requestId)).length).toBe(0);
    });

    it("requires a single-use proof of the exact scope before anything is written", async () => {
      const path = `affiliates/codes/${affiliate.codeId}/commission-settings`;
      const body = { ratePct: "12.5", reason: "reauth sequence", expectedVersion: 0 };
      const missing = await call("PUT", path, { who: manager, body, key: key() });
      expect(missing.status).toBe(401);
      expect(missing.body.error.code).toBe("ADMIN_REAUTH_PROOF_REQUIRED");
      const wrongScope = await call("PUT", path, {
        who: manager,
        body,
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(wrongScope.status).toBe(401);
      expect(wrongScope.body.error.code).toBe("ADMIN_REAUTH_PROOF_INVALID");
      const reused = await proof(manager, "AFFILIATE_COMMISSION_CHANGE");
      const first = await call("PUT", path, { who: manager, body, key: key(), proof: reused });
      expect(first.status).toBe(200);
      const second = await call("PUT", path, {
        who: manager,
        body: { ...body, expectedVersion: 1 },
        key: key(),
        proof: reused,
      });
      expect(second.status).toBe(401);
      expect(second.body.error.code).toBe("ADMIN_REAUTH_PROOF_INVALID");
      const versions = await db.client.query(
        "SELECT 1 FROM affiliate_commission_overrides WHERE affiliate_code_id=$1",
        [affiliate.codeId],
      );
      expect(versions.rowCount).toBe(1);
    });

    it("rejects malformed bodies with the validation code and an unknown field", async () => {
      const path = `affiliates/codes/${affiliate.codeId}/commission-settings`;
      const bad = await call("PUT", path, {
        who: manager,
        body: { ratePct: "10", reason: "ok reason", expectedVersion: 1, surprise: true },
        key: key(),
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe("VALIDATION_FAILED");
      const shortReason = await call("PUT", path, {
        who: manager,
        body: { ratePct: "10", reason: "no", expectedVersion: 1 },
        key: key(),
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(shortReason.status).toBe(400);
    });
  });

  // ------------------------------------------------------------------ overrides (V42)

  describe("commission settings (V42)", () => {
    it("sets, edits, disables and restores versions; boundaries 0 and 100 pass, outside refused", async () => {
      const code = await freshCode("OVR");
      const path = `affiliates/codes/${code.codeId}/commission-settings`;
      const put = async (ratePct: string | null, expectedVersion: number) =>
        call("PUT", path, {
          who: manager,
          body: { ratePct, reason: "boundary and restore", expectedVersion },
          key: key(),
          proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
        });
      const v1 = await put("50", 0);
      expect(v1.status).toBe(200);
      expect(v1.body.data).toMatchObject({
        versionNumber: 1,
        active: true,
        ratePct: "50.00000000",
      });
      const rows = await auditRows(v1.requestId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: "AFFILIATE_COMMISSION_OVERRIDE_SET",
        actor_id: manager.adminId,
        target_type: "AFFILIATE_CODE",
        target_id: code.codeId,
        before: { version: 0 },
      });
      // The stored override references exactly this audit event.
      expect(v1.body.data.auditEventId).toBe(rows[0]!.id);
      // RV5-2: exactly one completion event, linked to the write-ahead event.
      expect(await completedRows(v1.requestId)).toEqual([
        {
          action: "AFFILIATE_COMMISSION_OVERRIDE_SET_COMPLETED",
          after: { auditEventId: rows[0]!.id, idempotentReplay: false },
        },
      ]);
      expect((await put("100", 1)).body.data.ratePct).toBe("100.00000000");
      expect((await put("0", 2)).body.data.ratePct).toBe("0.00000000");
      const disabled = await put(null, 3);
      expect(disabled.body.data).toMatchObject({ versionNumber: 4, active: false, ratePct: null });

      const settings = await call("GET", path, { who: reader });
      expect(settings.status).toBe(200);
      expect(settings.body.data).toMatchObject({
        achievedTier: 0,
        effectiveRate: "5.00000000",
        source: "TIER",
        currentVersion: 4,
        protectedRates: { firstPurchase: "40.00000000", reactivation: "10.00000000" },
      });
      expect(settings.body.data.history).toHaveLength(4);

      for (const outside of ["100.00000001", "-0.00000001", "abc"]) {
        const refused = await put(outside, 4);
        expect([400]).toContain(refused.status);
        expect(refused.body.error.code).toMatch(/OVERRIDE_RATE_INVALID|VALIDATION_FAILED/);
      }
      const failed = await put("100.00000001", 4);
      const failedRows = await auditRows(failed.requestId);
      expect(failedRows.map((row) => row.action)).toEqual([
        "AFFILIATE_COMMISSION_OVERRIDE_SET",
        "AFFILIATE_COMMISSION_OVERRIDE_SET_FAILED",
      ]);
      expect(failedRows[1]!.after).toEqual({ errorCode: "OVERRIDE_RATE_INVALID" });
      const count = await db.client.query(
        "SELECT 1 FROM affiliate_commission_overrides WHERE affiliate_code_id=$1",
        [code.codeId],
      );
      expect(count.rowCount).toBe(4);
    });

    it("refuses a stale expectedVersion and an unknown code", async () => {
      const code = await freshCode("STALE");
      const path = `affiliates/codes/${code.codeId}/commission-settings`;
      const first = await call("PUT", path, {
        who: manager,
        body: { ratePct: "20", reason: "first edit", expectedVersion: 0 },
        key: key(),
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(first.status).toBe(200);
      const stale = await call("PUT", path, {
        who: manager,
        body: { ratePct: "30", reason: "stale edit", expectedVersion: 0 },
        key: key(),
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe("AFFILIATE_OVERRIDE_VERSION_CONFLICT");
      const unknown = await call("PUT", `affiliates/codes/${randomUUID()}/commission-settings`, {
        who: manager,
        body: { ratePct: "30", reason: "unknown code", expectedVersion: 0 },
        key: key(),
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe("AFFILIATE_CODE_NOT_FOUND");
    });

    it("stores the Idempotency-Key result and replays it; another body or admin is judged on its own", async () => {
      const code = await freshCode("IDEM");
      const path = `affiliates/codes/${code.codeId}/commission-settings`;
      const body = { ratePct: "33", reason: "idempotent edit", expectedVersion: 0 };
      const sharedKey = key();
      const first = await call("PUT", path, {
        who: manager,
        body,
        key: sharedKey,
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(first.status).toBe(200);
      const replay = await call("PUT", path, {
        who: manager,
        body,
        key: sharedKey,
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(replay.status).toBe(200);
      expect(replay.body.meta.replayed).toBe(true);
      expect(replay.body.data).toEqual(first.body.data);
      const replayRows = await auditRows(replay.requestId);
      expect(replayRows).toHaveLength(1);
      expect(replayRows[0]!.after).toEqual({ idempotentReplay: true });
      const versions = await db.client.query(
        "SELECT 1 FROM affiliate_commission_overrides WHERE affiliate_code_id=$1",
        [code.codeId],
      );
      expect(versions.rowCount).toBe(1);
      const stored = await db.client.query<{
        status: string;
        response_snapshot: { versionNumber: number };
      }>(
        `SELECT status,response_snapshot FROM idempotency_records
          WHERE scope='affiliate-admin:commission-settings' AND idempotency_key=$1`,
        [`${manager.adminId}:${sharedKey}`],
      );
      expect(stored.rows[0]).toMatchObject({
        status: "COMPLETED",
        response_snapshot: { versionNumber: 1 },
      });
      const changed = await call("PUT", path, {
        who: manager,
        body: { ...body, ratePct: "34" },
        key: sharedKey,
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(changed.status).toBe(409);
      expect(changed.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
      const missingKey = await call("PUT", path, {
        who: manager,
        body,
        key: null,
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(missingKey.status).toBe(400);
      expect(missingKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    });

    it("lets a failed command be retried with the same key and body once the cause is fixed", async () => {
      const code = await freshCode("RETRY");
      const path = `affiliates/codes/${code.codeId}/commission-settings`;
      const retryKey = key();
      const body = { ratePct: "44", reason: "retry after conflict", expectedVersion: 1 };
      const failed = await call("PUT", path, {
        who: manager,
        body,
        key: retryKey,
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(failed.status).toBe(409);
      await call("PUT", path, {
        who: manager,
        body: { ratePct: "10", reason: "bring version to one", expectedVersion: 0 },
        key: key(),
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      const retried = await call("PUT", path, {
        who: manager,
        body,
        key: retryKey,
        proof: await proof(manager, "AFFILIATE_COMMISSION_CHANGE"),
      });
      expect(retried.status).toBe(200);
      expect(retried.body.data.versionNumber).toBe(2);
    });
  });

  // ------------------------------------------------------------------ discounts (V43, V44)

  describe("D10 discount configuration (V43)", () => {
    const complete = {
      discountType: "PERCENTAGE",
      value: "10",
      capKind: "NONE",
      validFrom: "2026-01-01T00:00:00.000Z",
      eligiblePlans: ["ONE_STEP"],
      eligibleSizes: ["10000"],
      eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
    };

    it("drafts with no defaults, refuses an incomplete or unsafe activation, then activates, supersedes and disables", async () => {
      const draft = await call("POST", "affiliate-discounts/drafts", {
        who: manager,
        body: {
          fields: { discountType: "PERCENTAGE" },
          reason: "global draft",
          expectedLatestVersion: 0,
        },
        key: key(),
      });
      expect(draft.status).toBe(201);
      expect(draft.body.data).toMatchObject({ status: "DRAFT", scope: "GLOBAL", versionNumber: 1 });
      const id = draft.body.data.id as string;
      const draftAudit = await auditRows(draft.requestId);
      expect(draftAudit).toHaveLength(1);
      expect(draftAudit[0]!.action).toBe("AFFILIATE_DISCOUNT_DRAFT_CREATE");

      const incomplete = await call("POST", `affiliate-discounts/${id}/activate`, {
        who: manager,
        body: { reason: "too early", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(incomplete.status).toBe(409);
      expect(incomplete.body.error.code).toBe("AFFILIATE_DISCOUNT_DRAFT_INCOMPLETE");
      expect(incomplete.body.error.details.missing).toEqual(
        expect.arrayContaining(["value", "capKind", "validFrom", "eligiblePlans"]),
      );

      const preview = await call("POST", "affiliate-discounts/preview", {
        who: manager,
        body: { id },
        key: null,
      });
      expect(preview.status).toBe(201);
      expect(preview.body.data.complete).toBe(false);
      const previewAudit = await auditRows(preview.requestId);
      expect(previewAudit.map((row) => row.action)).toEqual(["AFFILIATE_DISCOUNT_PREVIEW"]);

      const unsafe = await call("PATCH", `affiliate-discounts/drafts/${id}`, {
        who: manager,
        body: { fields: { ...complete, discountType: "FIXED", value: "20" } },
        key: key(),
      });
      expect(unsafe.status).toBe(200);
      const unsafeActivate = await call("POST", `affiliate-discounts/${id}/activate`, {
        who: manager,
        body: { reason: "over discount", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(unsafeActivate.status).toBe(409);
      expect(unsafeActivate.body.error.code).toBe("AFFILIATE_DISCOUNT_CONFIG_UNSAFE");

      await call("PATCH", `affiliate-discounts/drafts/${id}`, {
        who: manager,
        body: { fields: complete },
        key: key(),
      });
      const full = await call("POST", "affiliate-discounts/preview", {
        who: manager,
        body: { id },
      });
      expect(full.body.data.complete).toBe(true);
      const activated = await call("POST", `affiliate-discounts/${id}/activate`, {
        who: manager,
        body: { reason: "go live", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(activated.status).toBe(201);
      expect(activated.body.data).toMatchObject({
        status: "ACTIVE",
        activatedByAdminId: manager.adminId,
      });
      const activatedAudit = await auditRows(activated.requestId);
      expect(activatedAudit[0]!.id).toBe(activated.body.data.activationAuditEventId);

      // A second draft replaces it; a stale expectedActiveVersion is a conflict.
      const second = await call("POST", "affiliate-discounts/drafts", {
        who: manager,
        body: { fields: { ...complete, value: "15" }, reason: "second", expectedLatestVersion: 1 },
        key: key(),
      });
      const secondId = second.body.data.id as string;
      const stale = await call("POST", `affiliate-discounts/${secondId}/activate`, {
        who: manager,
        body: { reason: "stale", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe("AFFILIATE_DISCOUNT_VERSION_CONFLICT");
      const replaced = await call("POST", `affiliate-discounts/${secondId}/activate`, {
        who: manager,
        body: { reason: "replace", expectedActiveVersion: 1 },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(replaced.body.data.status).toBe("ACTIVE");
      const list = await call("GET", "affiliate-discounts", { who: reader });
      expect(list.body.data.map((row: { status: string }) => row.status)).toEqual([
        "ACTIVE",
        "SUPERSEDED",
      ]);
      const disabled = await call("POST", `affiliate-discounts/${secondId}/disable`, {
        who: manager,
        body: { reason: "stop the program" },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(disabled.body.data.status).toBe("DISABLED");
    });

    it("keeps per-code discounts scoped to their code and previews the winning quote", async () => {
      const code = await freshCode("DISC");
      const other = await freshCode("DISCB");
      const base = `affiliates/codes/${code.codeId}/discount-settings`;
      const draft = await call("POST", `${base}/drafts`, {
        who: manager,
        body: { fields: complete, reason: "code draft", expectedLatestVersion: 0 },
        key: key(),
      });
      expect(draft.status).toBe(201);
      expect(draft.body.data).toMatchObject({ scope: "CODE", affiliateCodeId: code.codeId });
      const id = draft.body.data.id as string;
      const foreign = await call(
        "POST",
        `affiliates/codes/${other.codeId}/discount-settings/${id}/activate`,
        {
          who: manager,
          body: { reason: "wrong code", expectedActiveVersion: null },
          key: key(),
          proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
        },
      );
      expect(foreign.status).toBe(404);
      expect(foreign.body.error.code).toBe("AFFILIATE_DISCOUNT_NOT_FOUND");
      const globalMistake = await call("POST", `affiliate-discounts/${id}/activate`, {
        who: manager,
        body: { reason: "global route", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(globalMistake.status).toBe(404);
      const activated = await call("POST", `${base}/${id}/activate`, {
        who: manager,
        body: { reason: "activate code", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(activated.body.data.status).toBe("ACTIVE");
      const quote = await call(
        "GET",
        `affiliate-pricing/preview?plan=ONE_STEP&size=10000&weeks=2&purpose=PURCHASE&affiliateCodeId=${code.codeId}`,
        { who: reader },
      );
      expect(quote.status).toBe(200);
      expect(quote.body.data).toMatchObject({
        plan: "ONE_STEP",
        size: "10000.00000000",
        weeks: 2,
        gross: "29.98000000",
      });
      expect(Number(quote.body.data.net)).toBeLessThan(Number(quote.body.data.gross));
      expect(quote.body.data.commissionBasis).toBe(quote.body.data.net);
      const listed = await call("GET", base, { who: reader });
      expect(listed.body.data).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ D18 category policy

  describe("D18 category policy", () => {
    it("drafts, previews the closed gates, activates with its own proof and keeps history", async () => {
      const draft = await call("POST", "affiliates/category-policy/drafts", {
        who: manager,
        body: { values: {}, reason: "empty draft", expectedLatestVersion: 0 },
        key: key(),
      });
      expect(draft.status).toBe(201);
      const id = draft.body.data.id as string;
      const preview = await call("POST", "affiliates/category-policy/preview", {
        who: manager,
        body: { id },
      });
      expect(preview.status).toBe(201);
      expect(preview.body.data.closedGates.length).toBeGreaterThan(0);
      const patched = await call("PATCH", `affiliates/category-policy/drafts/${id}`, {
        who: manager,
        body: { values: { reactivationCountsTowardRenewals: false } },
        key: key(),
      });
      expect(patched.body.data.reactivationCountsTowardRenewals).toBe(false);
      const noProof = await call("POST", `affiliates/category-policy/${id}/activate`, {
        who: manager,
        body: { reason: "activate", expectedActiveVersion: null },
        key: key(),
      });
      expect(noProof.status).toBe(401);
      const wrongScope = await call("POST", `affiliates/category-policy/${id}/activate`, {
        who: manager,
        body: { reason: "activate", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(wrongScope.status).toBe(401);
      const activated = await call("POST", `affiliates/category-policy/${id}/activate`, {
        who: manager,
        body: { reason: "activate", expectedActiveVersion: null },
        key: key(),
        proof: await proof(manager, "AFFILIATE_CATEGORY_POLICY_ACTIVATE"),
      });
      expect(activated.status).toBe(201);
      expect(activated.body.data.status).toBe("ACTIVE");
      const audit = await auditRows(activated.requestId);
      expect(audit[0]!.id).toBe(activated.body.data.activationAuditEventId);
      const current = await call("GET", "affiliates/category-policy", { who: reader });
      expect(current.body.data.active.id).toBe(id);
      const history = await call("GET", "affiliates/category-policy/history", { who: reader });
      expect(history.body.data).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ withdrawals (V50)

  describe("withdrawal finance", () => {
    async function requestedWithdrawal() {
      const seeded = await freshCode("WDR");
      const buyer = await seedUser(db, T0);
      const attribution = new AffiliateAttributionService();
      const period = (
        await withTransaction(db.client.pool, (tx) =>
          attribution.recordCode(tx, {
            buyerUserId: buyer,
            code: seeded.code,
            source: "CHECKOUT",
          }),
        )
      ).period;
      const obligation = await seedRollingObligation(db, {
        userId: buyer,
        at: T0,
        weeks: 1,
        unitPrice: "1000.00000000",
        category: "FIRST_PURCHASE",
        attribution: { periodId: period.id, codeId: seeded.codeId },
      });
      await withTransaction(db.client.pool, (tx) =>
        new AffiliateCommissionService().recognizeInTransaction(tx, {
          payment: { id: obligation.paymentId },
          obligation: { id: obligation.obligationId },
          now: T0,
          ledgerReceiptId: null,
        }),
      );
      const row = (
        await withdrawals.request(seeded.userId, {
          amount: "100.00000000",
          destination: { asset: "USDT", network: "TRC20", wallet: WALLET, confirmWallet: WALLET },
          idempotencyKey: key(),
        })
      ).withdrawal;
      return { seeded, row };
    }

    it("lists, approves and records evidence with RBAC, reauth, versions and idempotency; no wallet in any response", async () => {
      const { row } = await requestedWithdrawal();
      const list = await call("GET", "affiliates/withdrawals?status=REQUESTED", { who: reader });
      expect(list.status).toBe(200);
      expect(list.body.data.map((entry: { id: string }) => entry.id)).toContain(row.id);

      const denied = await call("POST", `affiliates/withdrawals/${row.id}/decision`, {
        who: reader,
        body: { action: "APPROVE", reason: "not allowed", expectedVersion: row.version },
        key: key(),
        proof: await proof(reader, "AFFILIATE_WITHDRAWAL_DECISION"),
      });
      expect(denied.body.error.code).toBe("ADMIN_PERMISSION_DENIED");
      const noProof = await call("POST", `affiliates/withdrawals/${row.id}/decision`, {
        who: manager,
        body: { action: "APPROVE", reason: "no proof", expectedVersion: row.version },
        key: key(),
      });
      expect(noProof.status).toBe(401);
      const stale = await call("POST", `affiliates/withdrawals/${row.id}/decision`, {
        who: manager,
        body: { action: "APPROVE", reason: "stale", expectedVersion: row.version + 5 },
        key: key(),
        proof: await proof(manager, "AFFILIATE_WITHDRAWAL_DECISION"),
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe("AFFILIATE_WITHDRAWAL_VERSION_CONFLICT");

      const decisionKey = key();
      const decision = {
        action: "APPROVE",
        reason: "approved by finance",
        expectedVersion: row.version,
      };
      const approved = await call("POST", `affiliates/withdrawals/${row.id}/decision`, {
        who: manager,
        body: decision,
        key: decisionKey,
        proof: await proof(manager, "AFFILIATE_WITHDRAWAL_DECISION"),
      });
      expect(approved.status).toBe(201);
      expect(approved.body.data).toMatchObject({
        status: "APPROVED",
        decidedByAdminId: manager.adminId,
      });
      const replay = await call("POST", `affiliates/withdrawals/${row.id}/decision`, {
        who: manager,
        body: decision,
        key: decisionKey,
        proof: await proof(manager, "AFFILIATE_WITHDRAWAL_DECISION"),
      });
      expect(replay.body.meta.replayed).toBe(true);
      expect(replay.body.data).toEqual(approved.body.data);
      const duplicate = await call("POST", `affiliates/withdrawals/${row.id}/decision`, {
        who: manager,
        body: decision,
        key: key(),
        proof: await proof(manager, "AFFILIATE_WITHDRAWAL_DECISION"),
      });
      expect(duplicate.status).toBe(409);

      const attempt = await call("POST", `affiliates/withdrawals/${row.id}/attempts`, {
        who: manager,
        body: { outcome: "CONFIRMED", providerReference: hex("a"), evidenceFingerprint: hex("5") },
        key: key(),
        proof: await proof(manager, "AFFILIATE_WITHDRAWAL_DECISION"),
      });
      expect(attempt.status).toBe(201);
      expect(attempt.body.data.withdrawal).toMatchObject({
        status: "PAID",
        settlementReference: hex("a"),
      });
      const attempts = await call("GET", `affiliates/withdrawals/${row.id}/attempts`, {
        who: reader,
      });
      expect(attempts.body.data).toHaveLength(1);

      for (const reply of [list, approved, replay, attempt, attempts])
        expect(JSON.stringify(reply.body)).not.toContain(WALLET);
      const stored = await db.client.query<{ n: string }>(
        "SELECT count(*)::text n FROM admin_audit_events WHERE action LIKE 'AFFILIATE_WITHDRAWAL_%' AND after::text LIKE $1",
        [`%${WALLET}%`],
      );
      expect(stored.rows[0]!.n).toBe("0");
    });

    it("refuses a transfer record that is not for an approved request", async () => {
      const { row } = await requestedWithdrawal();
      const early = await call("POST", `affiliates/withdrawals/${row.id}/attempts`, {
        who: manager,
        body: { outcome: "CONFIRMED", providerReference: hex("b"), evidenceFingerprint: hex("6") },
        key: key(),
        proof: await proof(manager, "AFFILIATE_WITHDRAWAL_DECISION"),
      });
      expect(early.status).toBe(409);
      expect(early.body.error.code).toBe("AFFILIATE_WITHDRAWAL_STATE_INVALID");
    });
  });

  // ------------------------------------------------------------------ directory

  describe("directory", () => {
    it("shows lifetime renewals, tier, next threshold and money without wallet data", async () => {
      const list = await call("GET", "affiliates?limit=50", { who: reader });
      expect(list.status).toBe(200);
      const entry = list.body.data.find(
        (row: { affiliateId: string }) => row.affiliateId === affiliate.affiliateId,
      );
      expect(entry).toMatchObject({
        achievedTier: 0,
        tierRate: "5.00000000",
        nextThreshold: "50",
        available: "0.00000000",
      });
      const detail = await call("GET", `affiliates/${affiliate.affiliateId}`, { who: reader });
      expect(detail.body.data.codes).toHaveLength(1);
      expect((await call("GET", `affiliates/${randomUUID()}`, { who: reader })).status).toBe(404);
      const codes = await call("GET", "affiliates/codes", { who: reader });
      expect(codes.body.data.length).toBeGreaterThan(0);
    });
  });
});
