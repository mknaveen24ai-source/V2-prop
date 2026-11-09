import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  Controller,
  Inject,
  Module,
  Post,
  Req,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import { APP_INTERCEPTOR, NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { insertAccountRiskHold, withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { generate, generateSecret } from "otplib";
import { createClient } from "redis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AdminAuthService } from "../../modules/auth/admin/index.js";
import {
  encryptTotpSecret,
  hashPassword,
  parseCookies,
  type BrowserRequest,
} from "../../modules/auth/shared/index.js";
import { SupportAuthService } from "../../modules/auth/support/index.js";
import { AdminCouponController } from "../../modules/coupons/admin-coupon.controller.js";
import { AdminRollingCouponController } from "../../modules/billing/rolling-billing.controller.js";
import { CouponService } from "../../modules/coupons/coupon-service.js";
import { RiskHoldsController } from "../../modules/risk-holds/risk-holds.controller.js";
import { RiskHoldsService } from "../../modules/risk-holds/risk-holds.service.js";
import { SupportAgentController } from "../../modules/support/presentation/support-agent.controller.js";
import { SupportWorkspaceService } from "../../modules/support/application/support-workspace.service.js";
import { AdminTraderJourneyService } from "../../modules/users/application/admin-trader-journey.service.js";
import { UserApiService } from "../../modules/users/application/user-api.service.js";
import { AdminUsersController } from "../../modules/users/presentation/admin-users.controller.js";
import { ApiErrorFilter } from "../http/api-error.filter.js";
import { RequestIdMiddleware } from "../http/request-id.middleware.js";
import type { RuntimeClients } from "../infrastructure/runtime-clients.js";
import { RuntimeClients as RuntimeClientsToken } from "../infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../security/auth-surface.js";
import { AdminAudit } from "./admin-audit.decorators.js";
import { AdminAuditInterceptor } from "./admin-audit.interceptor.js";
import { recordAdminAuditEvent } from "./admin-audit.recorder.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const PASSWORD = "correct horse battery staple";
const NOW = new Date("2026-10-14T12:00:00.000Z");
const USER_AGENT = "prop-venturas-audit-test/1.0";

interface AuditRow {
  surface: string;
  actor_id: string | null;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  user_agent: string | null;
  request_id: string;
  recorded_in_transaction: boolean;
}

// Probe handlers exercise the interceptor contract itself: record-then-fail, never-record and
// record-correctly. They authenticate through the real AdminAuthService like every admin route.
let probeAuth: AdminAuthService;
@Controller("admin/audit-probe")
class AuditProbeController {
  constructor(@Inject(RuntimeClientsToken) private readonly clients: RuntimeClients) {}

  private async actor(request: BrowserRequest) {
    const token = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (token === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    await probeAuth.authenticate(token);
  }

  @Post("records")
  @AdminAudit({ action: "PROBE_RECORDS", targetType: "PROBE", targetParam: "none" })
  async records(@Req() request: BrowserRequest) {
    await this.actor(request);
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await recordAdminAuditEvent(transaction, {
        targetId: "probe-1",
        after: {
          note: "kept",
          password: "never-store-this",
          nested: { totpCode: "123456", reauthProof: "proof", authorizationHeader: "Bearer x" },
        },
      });
    });
    return { data: { ok: true } };
  }

  @Post("fails-after-record")
  @AdminAudit({ action: "PROBE_ROLLBACK", targetType: "PROBE" })
  async failsAfterRecord(@Req() request: BrowserRequest) {
    await this.actor(request);
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await recordAdminAuditEvent(transaction, { targetId: "probe-rolled-back" });
      throw new Error("ADMIN_PROBE_ACTION_FAILED");
    });
    return { data: { ok: false } };
  }

  @Post("never-records")
  @AdminAudit({ action: "PROBE_UNRECORDED", targetType: "PROBE" })
  async neverRecords(@Req() request: BrowserRequest) {
    await this.actor(request);
    return { data: { ok: true } };
  }
}

describe("admin audit trail written in the action transaction (O-02)", () => {
  let database: IsolatedTestDatabase;
  let clients: RuntimeClients;
  let app: INestApplication;
  let origin: string;
  let admin: AdminAuthService;
  let support: SupportAuthService;
  let workspace: SupportWorkspaceService;
  const config = loadApiConfig();
  const redis = createClient({ url: config.redis.url });
  const csrf = "c".repeat(32);
  let display = 840000;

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
    admin = new AdminAuthService(clients);
    probeAuth = admin;
    support = new SupportAuthService(clients);
    workspace = new SupportWorkspaceService(clients);

    @Module({
      controllers: [
        AuditProbeController,
        AdminUsersController,
        RiskHoldsController,
        AdminCouponController,
        AdminRollingCouponController,
        SupportAgentController,
      ],
      providers: [
        { provide: RuntimeClientsToken, useValue: clients },
        { provide: AdminAuthService, useValue: admin },
        { provide: SupportAuthService, useValue: support },
        { provide: SupportWorkspaceService, useValue: workspace },
        { provide: UserApiService, useFactory: () => new UserApiService(clients) },
        {
          provide: AdminTraderJourneyService,
          useFactory: () => new AdminTraderJourneyService(clients),
        },
        { provide: RiskHoldsService, useFactory: () => new RiskHoldsService(clients) },
        { provide: CouponService, useFactory: () => new CouponService(clients.database) },
        { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor },
      ],
    })
    class AuditHttpFixture implements NestModule {
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply(RequestIdMiddleware).forRoutes("*");
      }
    }
    app = await NestFactory.create(AuditHttpFixture, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  }, 60_000);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    if (redis.isOpen) await redis.quit();
    await database?.close();
    await database?.destroy();
  });

  async function seedAdmin(role: "ADMIN" | "SUPER_ADMIN" = "SUPER_ADMIN") {
    const adminId = randomUUID();
    const email = `${adminId}@audit.example.test`;
    const secret = generateSecret();
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Audit Admin',$3,'ACTIVE',1,true,$4,$5,$5,0)`,
      [adminId, email, role, encryptTotpSecret(secret, config.auth.admin.totpEncryptionKey), NOW],
    );
    await database.client.query(
      `INSERT INTO admin_credentials (admin_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [adminId, await hashPassword(PASSWORD, config.auth.argon2), NOW],
    );
    const challenge = await admin.login({ email, password: PASSWORD });
    const code = await generate({ secret });
    const session = await admin.verifySecondFactor(challenge.preauthCredential, { code });
    const principal = await admin.authenticate(session.accessToken);
    return { adminId, email, secret, token: session.accessToken, principal };
  }

  async function reauthProof(
    seeded: Awaited<ReturnType<typeof seedAdmin>>,
    scope: "RISK_HOLD_RESOLUTION",
  ) {
    const code = await generate({ secret: seeded.secret });
    return (
      await admin.reauthenticate(seeded.principal, { password: PASSWORD, totpCode: code, scope })
    ).proof;
  }

  function adminHeaders(token: string, extra: Record<string, string> = {}) {
    return {
      "content-type": "application/json",
      "user-agent": USER_AGENT,
      cookie: `${AUTH_COOKIES.ADMIN.access}=${token}; ${config.cookies.csrfCookieName}=${csrf}`,
      origin: config.corsAllowedOrigins[0]!,
      "x-csrf-token": csrf,
      ...extra,
    };
  }

  async function post(path: string, headers: Record<string, string>, body: unknown = {}) {
    const requestId = `audit-test-${randomUUID()}`;
    const response = await fetch(`${origin}/api/v1/${path}`, {
      method: "POST",
      headers: { ...headers, "x-request-id": requestId },
      body: JSON.stringify(body),
    });
    return { response, requestId };
  }

  async function auditRows(requestId: string): Promise<AuditRow[]> {
    const result = await database.client.query<AuditRow>(
      `SELECT surface,actor_id,actor_role,action,target_type,target_id,before,after,host(ip) AS ip,
              user_agent,request_id,recorded_in_transaction
         FROM admin_audit_events WHERE request_id=$1 ORDER BY occurred_at,id`,
      [requestId],
    );
    return result.rows;
  }

  async function seedUser(status = "ACTIVE") {
    const userId = randomUUID();
    display += 1;
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,$2,$3,$3,$4,$5,$5)`,
      [userId, display, `${userId}@audit.test`, status, NOW],
    );
    return userId;
  }

  it("records exactly one fully attributed row for an admin user suspension", async () => {
    const seeded = await seedAdmin();
    const userId = await seedUser();
    const { response, requestId } = await post(
      `admin/users/${userId}/suspend`,
      adminHeaders(seeded.token),
      { reason: "Chargeback investigation" },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("x-request-id")).toBe(requestId);
    const rows = await auditRows(requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      surface: "ADMIN",
      actor_id: seeded.adminId,
      actor_role: "SUPER_ADMIN",
      action: "USER_SUSPEND",
      target_type: "USER",
      target_id: userId,
      user_agent: USER_AGENT,
      request_id: requestId,
      recorded_in_transaction: true,
      before: { status: "ACTIVE" },
      after: { status: "SUSPENDED", reason: "Chargeback investigation" },
    });
    expect(rows[0]?.ip).toMatch(/127\.0\.0\.1$/);
  });

  it("records a risk hold resolution (reauth proof consumed) with before and after evidence", async () => {
    const seeded = await seedAdmin();
    const userId = await seedUser();
    const accountId = randomUUID();
    await database.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,
         balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,
         rule_snapshot,rule_snapshot_version,created_at,updated_at)
       VALUES($1,$2,$3,'FUNDED','USD',10000,10000,10000,0,0,'ACTIVE','{"version":1}'::jsonb,1,$4,$4)`,
      [accountId, userId, `AUD-${display}`, NOW],
    );
    const epochId = randomUUID();
    await database.client.query(
      `INSERT INTO engine_risk_continuity_epochs(id,engine_instance_id,status,predecessor_state,
         opened_at,evidence_complete_through,checkpointed_at,bootstrap_held_account_count)
       VALUES($1,'engine-audit','OPEN','NONE_BOOTSTRAP',$2,$2,$2,0)`,
      [epochId, NOW],
    );
    const holdId = randomUUID();
    await withTransaction(database.client.pool, (transaction) =>
      insertAccountRiskHold(transaction, {
        id: holdId,
        tradingAccountId: accountId,
        holdKind: "RISK_INTERVAL_UNCERTAIN",
        sourceKey: epochId,
        continuityEpochId: epochId,
        affectedFrom: new Date(NOW.getTime() - 60_000),
        affectedUntil: NOW,
        evidence: { kind: "RISK_INTERVAL_UNCERTAIN", captured: { equity: "97900" } },
        createdAt: NOW,
      }),
    );
    const detail = await new RiskHoldsService(clients).detail(holdId);
    const proof = await reauthProof(seeded, "RISK_HOLD_RESOLUTION");
    const { response, requestId } = await post(
      `admin/risk-holds/${holdId}/resolve`,
      adminHeaders(seeded.token, { "x-admin-reauth-proof": proof }),
      {
        decision: "NO_CLAIM",
        category: "NOT_EXPOSED_DURING_INTERVAL",
        reason: "Provider quotes show no exposure in the interval",
        evidence: {
          summary: "No open positions for the whole interval",
          references: ["provider-export://2026-10-14/EURUSD"],
          documentSha256: "a".repeat(64),
        },
        expectedVersion: detail.version,
        idempotencyKey: randomUUID(),
      },
    );
    expect(await response.clone().text()).toContain("RESOLVED_NO_CLAIM");
    expect(response.status).toBe(201);
    const rows = await auditRows(requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: seeded.adminId,
      actor_role: "SUPER_ADMIN",
      action: "RISK_HOLD_RESOLVE",
      target_type: "ACCOUNT_RISK_HOLD",
      target_id: holdId,
      recorded_in_transaction: true,
    });
    expect(rows[0]?.before).toMatchObject({ status: "PENDING_RECONCILIATION" });
    expect(rows[0]?.after).toMatchObject({
      status: "RESOLVED_NO_CLAIM",
      reason: "Provider quotes show no exposure in the interval",
    });
    // The re-authentication proof is a credential: it must not appear anywhere in the trail.
    expect(JSON.stringify(rows)).not.toContain(proof);
  });

  it("records a coupon creation with the resulting campaign as the after-state", async () => {
    const seeded = await seedAdmin();
    // Phase 10: campaigns are created only on the rolling route (no Monday period).
    const startsAt = new Date(Date.now() + 86_400_000);
    const body = {
      code: `AUDIT${Date.now()}`,
      campaignName: "Audit coverage campaign",
      description: "",
      discountType: "PERCENTAGE",
      discountValue: "10",
      active: false,
      draft: true,
      startsAt: startsAt.toISOString(),
      expiresAt: new Date(startsAt.getTime() + 7 * 86_400_000).toISOString(),
      globalUsageLimit: 100,
      budget: null,
      terms: {
        productIds: [],
        accountSizes: [],
        allActiveProducts: true,
        purposes: ["SUBSCRIPTION_PURCHASE"],
        firstPurchaseOnly: false,
        customerIds: [],
      },
      reason: "Launch campaign for the audit test",
    };
    const { response, requestId } = await post(
      "admin/coupons/rolling",
      adminHeaders(seeded.token),
      body,
    );
    expect(await response.clone().text()).toContain(body.code.toUpperCase());
    expect(response.status).toBe(201);
    const rows = await auditRows(requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: seeded.adminId,
      action: "COUPON_ROLLING_CREATE",
      target_type: "COUPON",
      before: null,
      after: { campaign_name: "Audit coverage campaign", reason: body.reason },
    });
    expect(rows[0]?.target_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("attributes a support-agent action to the SUPPORT surface and the agent", async () => {
    const supportAgentId = randomUUID();
    const email = `${supportAgentId}@support.audit.test`;
    await database.client.query(
      `INSERT INTO support_agents(id,email_normalized,email_original,display_name,status,token_version,
         created_at,updated_at,version) VALUES($1,$2,$2,'Audit Agent','ACTIVE',1,$3,$3,0)`,
      [supportAgentId, email, NOW],
    );
    await database.client.query(
      `INSERT INTO support_credentials(support_agent_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES($1,$2,$3,$3,$3)`,
      [supportAgentId, await hashPassword(PASSWORD, config.auth.argon2), NOW],
    );
    for (const permission of ["ticket.list", "ticket.read", "ticket.claim"])
      await database.client.query(
        `INSERT INTO support_agent_permissions(support_agent_id,permission_key,granted_at)
         VALUES($1,$2,$3)`,
        [supportAgentId, permission, NOW],
      );
    const session = await support.login({ email, password: PASSWORD });
    const userId = await seedUser();
    const ticket = await workspace.createTraderTicket({
      userId,
      category: "ACCOUNT",
      subject: "Audit ticket",
      description: "Please help",
      clientMessageId: randomUUID(),
    });
    const { response, requestId } = await post(`support-agent/tickets/${ticket.id}/claim`, {
      "content-type": "application/json",
      "user-agent": USER_AGENT,
      cookie: `${AUTH_COOKIES.SUPPORT.access}=${session.accessToken}; ${AUTH_COOKIES.SUPPORT.csrf}=${csrf}`,
      origin: config.corsAllowedOrigins[0]!,
      "x-csrf-token": csrf,
    });
    expect(response.status).toBe(201);
    const rows = await auditRows(requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      surface: "SUPPORT",
      actor_id: supportAgentId,
      actor_role: "SUPPORT_AGENT",
      action: "SUPPORT_TICKET_CLAIM",
      target_type: "SUPPORT_TICKET",
      target_id: ticket.id,
      before: { assignedAgentId: null },
      after: { assignedAgentId: supportAgentId },
    });
  });

  it("redacts secrets before storage and keeps ordinary fields", async () => {
    const seeded = await seedAdmin();
    const { response, requestId } = await post(
      "admin/audit-probe/records",
      adminHeaders(seeded.token),
    );
    expect(response.status).toBe(201);
    const [row] = await auditRows(requestId);
    expect(row?.after).toEqual({
      note: "kept",
      password: "[REDACTED]",
      nested: {
        totpCode: "[REDACTED]",
        reauthProof: "[REDACTED]",
        authorizationHeader: "[REDACTED]",
      },
    });
  });

  it("leaves no audit row when the action fails after the audit insert (same transaction)", async () => {
    const seeded = await seedAdmin();
    const { response, requestId } = await post(
      "admin/audit-probe/fails-after-record",
      adminHeaders(seeded.token),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await auditRows(requestId)).toEqual([]);
    const leaked = await database.client.query(
      "SELECT 1 FROM admin_audit_events WHERE target_id='probe-rolled-back'",
      [],
    );
    expect(leaked.rowCount).toBe(0);
  });

  it("fails an audited handler that succeeded without recording, in test mode", async () => {
    const seeded = await seedAdmin();
    const { response, requestId } = await post(
      "admin/audit-probe/never-records",
      adminHeaders(seeded.token),
    );
    expect(response.status).toBe(500);
    expect(await auditRows(requestId)).toEqual([]);
  });

  it("writes a clearly marked fallback row outside test mode instead of losing the action", async () => {
    const seeded = await seedAdmin();
    vi.stubEnv("NODE_ENV", "production");
    const { response, requestId } = await post(
      "admin/audit-probe/never-records",
      adminHeaders(seeded.token),
    );
    expect(response.status).toBe(201);
    const rows = await auditRows(requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: seeded.adminId,
      actor_role: "SUPER_ADMIN",
      action: "PROBE_UNRECORDED",
      recorded_in_transaction: false,
    });
  });

  it("does not audit a request that is refused before the action (no actor, no mutation)", async () => {
    const userId = await seedUser();
    const { response, requestId } = await post(
      `admin/users/${userId}/suspend`,
      {
        "content-type": "application/json",
        origin: config.corsAllowedOrigins[0]!,
      },
      { reason: "No credentials" },
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await auditRows(requestId)).toEqual([]);
  });
});
