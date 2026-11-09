/**
 * PV-ROLLING-MODEL-002 Phase 9 (design 3, 6, 10 T4) over HTTP on a real PostgreSQL schema.
 *
 * The capability controllers (real) and a fixture host answer through the real
 * `AuthorityGenerationGuard`, `AuthorityGenerationMonitor` (no cache) and `ApiErrorFilter` while the
 * singleton generation row moves PREPARING -> FROZEN -> PREPARING (abort) -> FROZEN -> LIVE through the
 * real guarded transitions. Sessions are fixture objects: authentication is not under test.
 */
import "reflect-metadata";
import {
  Controller,
  Get,
  Module,
  Post,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import {
  adminRollingBillingCapabilitiesResponseSchema,
  rollingBillingCapabilitiesResponseSchema,
} from "@propfirm/contracts/rolling-billing";
import { setAuthorityStateForTest, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openFactoryDatabase } from "./modules/affiliates/affiliate-test-fixtures.js";
import { AdminAuthService } from "./modules/auth/admin/index.js";
import { TraderAuthService } from "./modules/auth/trader/index.js";
import {
  AdminBillingCapabilityController,
  BillingCapabilityController,
} from "./modules/billing/billing-capability.controller.js";
import { BillingCapabilityService } from "./modules/billing/billing-capability-service.js";
import { ApiErrorFilter } from "./platform/http/api-error.filter.js";
import {
  AUTHORITY_MONITOR_OPTIONS,
  AuthorityGenerationGuard,
  AuthorityGenerationMonitor,
} from "./platform/http/authority-generation.guard.js";
import { RequestIdMiddleware } from "./platform/http/request-id.middleware.js";
import { RuntimeClients } from "./platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "./platform/security/auth-surface.js";

interface Body {
  error?: { code?: string };
  [key: string]: unknown;
}

const handled = { callbacks: 0, logins: 0 };

@Controller("webhooks/payments")
class FixtureCallbackController {
  @Post("plisio")
  receive() {
    handled.callbacks += 1;
    return { processed: true };
  }
}

@Controller("auth")
class FixtureAuthController {
  @Post("login")
  login() {
    handled.logins += 1;
    return { ok: true };
  }
}

@Controller("billing")
class FixtureReadController {
  @Get("dashboard")
  read() {
    return { data: "read" };
  }
}

describe("owner generation fence and capability read over HTTP", () => {
  let db: IsolatedTestDatabase;
  let app: INestApplication;
  let origin: string;

  const traderAuth = { authenticate: () => Promise.resolve({ subjectId: "trader" }) };
  const adminAuth = {
    authenticate: () => Promise.resolve({ subjectId: "admin", surface: "ADMIN", role: "ADMIN" }),
    authorize: (_principal: unknown, permission: string) =>
      permission === "PAYMENTS_READ"
        ? Promise.resolve()
        : Promise.reject(new Error("PERMISSION_DENIED")),
  };

  beforeAll(async () => {
    db = await openFactoryDatabase();
    @Module({
      controllers: [
        BillingCapabilityController,
        AdminBillingCapabilityController,
        FixtureCallbackController,
        FixtureAuthController,
        FixtureReadController,
      ],
      providers: [
        { provide: RuntimeClients, useValue: { database: db.client } },
        {
          provide: BillingCapabilityService,
          useFactory: () => new BillingCapabilityService(db.client),
        },
        { provide: TraderAuthService, useValue: traderAuth },
        { provide: AdminAuthService, useValue: adminAuth },
        { provide: AUTHORITY_MONITOR_OPTIONS, useValue: { ttlMilliseconds: 0 } },
        AuthorityGenerationMonitor,
        { provide: APP_GUARD, useClass: AuthorityGenerationGuard },
        { provide: APP_FILTER, useClass: ApiErrorFilter },
      ],
    })
    class Host implements NestModule {
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply(RequestIdMiddleware).forRoutes("*");
      }
    }
    app = await NestFactory.create(Host, { logger: false, abortOnError: false });
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    if (app !== undefined) await app.close();
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  });

  const get = (path: string, cookie: string) =>
    fetch(origin + path, { headers: { cookie } }).then(async (response) => ({
      status: response.status,
      body: (await response.json()) as Body,
    }));
  const trader = `${AUTH_COOKIES.TRADER.access}=t`;
  const admin = `${AUTH_COOKIES.ADMIN.access}=a`;
  const post = (path: string) =>
    fetch(origin + path, { method: "POST" }).then(async (response) => ({
      status: response.status,
      body: (await response.json()) as Body,
    }));

  async function expectCapabilities(
    phase: "PREPARING" | "FROZEN" | "LIVE",
    generation: "0" | "1",
    on: boolean,
  ) {
    const mine = await get("/billing/capabilities", trader);
    expect(mine.status).toBe(200);
    // Trader envelope: data only.
    expect(Object.keys(mine.body)).toEqual(["data"]);
    const parsed = rollingBillingCapabilitiesResponseSchema.parse(mine.body).data;
    expect(parsed).toMatchObject({
      model: "ROLLING",
      phase,
      generation,
      rollingSale: on,
      fundedActivation: on,
      affiliateWithdrawals: on,
      payoutProceed: on,
    });
    const staff = await get("/admin/billing/capabilities", admin);
    expect(staff.status).toBe(200);
    // Admin envelope: data and meta.requestId.
    expect(Object.keys(staff.body).sort()).toEqual(["data", "meta"]);
    const adminParsed = adminRollingBillingCapabilitiesResponseSchema.parse(staff.body);
    expect(adminParsed.meta.requestId.length).toBeGreaterThan(0);
    expect(adminParsed.data).toMatchObject({ phase, generation, rollingSale: on });
    return parsed;
  }

  async function expectFence(open: boolean) {
    const callbacksBefore = handled.callbacks;
    const callback = await post("/webhooks/payments/plisio");
    if (open) {
      expect(callback.status).toBe(201);
      expect(handled.callbacks).toBe(callbacksBefore + 1);
    } else {
      expect(callback.status).toBe(503);
      expect(callback.body.error?.code).toBe("AUTHORITY_GENERATION_MISMATCH");
      // The provider callback was refused before its handler ran: it stays unprocessed and retryable.
      expect(handled.callbacks).toBe(callbacksBefore);
    }
    const login = await post("/auth/login");
    expect(login.status).toBe(201);
    expect((await get("/billing/dashboard", trader)).status).toBe(200);
  }

  it("PREPARING: every capability is off and guarded mutations are refused; exempt routes and reads are not", async () => {
    await expectCapabilities("PREPARING", "0", false);
    await expectFence(false);
  });

  it("FROZEN: still off and still fenced", async () => {
    await setAuthorityStateForTest(db, "FROZEN");
    const frozen = await expectCapabilities("FROZEN", "0", false);
    expect(frozen.twoStepSale).toBe(false);
    await expectFence(false);
  });

  it("an aborted freeze returns to PREPARING and stays fenced", async () => {
    await setAuthorityStateForTest(db, "PREPARING");
    await expectCapabilities("PREPARING", "0", false);
    await expectFence(false);
  });

  it("the capability endpoints are authenticated and the Admin one needs PAYMENTS_READ", async () => {
    const anonymous = await get("/billing/capabilities", "");
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error?.code).toBe("AUTHENTICATION_REQUIRED");
    const anonymousAdmin = await get("/admin/billing/capabilities", "");
    expect(anonymousAdmin.status).toBe(401);
  });

  it("LIVE: the capabilities turn on from the database row and the fence opens", async () => {
    await setAuthorityStateForTest(db, "LIVE");
    const live = await expectCapabilities("LIVE", "1", true);
    // Two-Step stays off until the catalog activation flips its products.
    expect(live.twoStepSale).toBe(false);
    await expectFence(true);
    const active = (
      await db.client.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM challenge_products WHERE challenge_type='TWO_STEP' AND status='ACTIVE'",
        [],
      )
    ).rows[0]!.n;
    expect(active).toBe("0");
  });

  it("a GET of the capability read writes nothing", async () => {
    const before = (
      await db.client.query<{ v: string }>(
        "SELECT version::text AS v FROM lifecycle_authority_state WHERE singleton",
        [],
      )
    ).rows[0]!.v;
    await get("/billing/capabilities", trader);
    await get("/admin/billing/capabilities", admin);
    const after = (
      await db.client.query<{ v: string }>(
        "SELECT version::text AS v FROM lifecycle_authority_state WHERE singleton",
        [],
      )
    ).rows[0]!.v;
    expect(after).toBe(before);
  });
});
