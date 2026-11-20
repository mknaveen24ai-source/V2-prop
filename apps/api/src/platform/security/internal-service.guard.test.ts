import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InternalAccountLifecycleController } from "../../modules/account-lifecycle/internal-account-lifecycle.controller.js";
import { AccountLifecycleService } from "../../modules/account-lifecycle/account-lifecycle-service.js";
import { InternalChallengeCompletionController } from "../../modules/challenges/presentation/internal-challenge-completion.controller.js";
import { InternalPaymentReconciliationController } from "../../modules/commerce/presentation/internal-payment-reconciliation.controller.js";
import { InternalCompetitionRewardsController } from "../../modules/competitions/internal-competition-rewards.controller.js";
import { InternalFraudController } from "../../modules/fraud/internal-fraud.controller.js";
import { InternalPayoutReconciliationController } from "../../modules/payouts/presentation/internal-payout-reconciliation.controller.js";
import { InternalPrivacyController } from "../../modules/privacy/presentation/internal-privacy.controller.js";
import { InternalRealtimeTicketController } from "../../modules/realtime/presentation/realtime-auth.controller.js";
import { RealtimeTicketService } from "../../modules/realtime/application/realtime-ticket.service.js";
import { ApiErrorFilter } from "../http/api-error.filter.js";
import { InternalServiceGuard } from "./internal-service.guard.js";
import { RouteAudienceGuard } from "./route-audience.guard.js";

const SECRET =
  process.env["INTERNAL_SERVICE_AUTH_SECRET"] ?? "bG9jYWwtb25seS1pbnRlcm5hbC1zZXJ2aWNlLWtleS12MSEh";
Object.assign(process.env, {
  APP_ENV: "test",
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5433/test",
  REDIS_URL: "redis://127.0.0.1:6380",
  INTERNAL_SERVICE_AUTH_SECRET: SECRET,
});

describe("every internal controller authenticates in a guard (S-13)", () => {
  const controllers = [
    InternalAccountLifecycleController,
    InternalChallengeCompletionController,
    InternalPaymentReconciliationController,
    InternalCompetitionRewardsController,
    InternalFraudController,
    InternalPayoutReconciliationController,
    InternalPrivacyController,
    InternalRealtimeTicketController,
  ];
  it.each(controllers.map((c) => [c.name, c] as const))("%s uses InternalServiceGuard", (_n, c) => {
    const guards = Reflect.getMetadata("__guards__", c) as unknown[] | undefined;
    expect(Array.isArray(guards) && guards.includes(InternalServiceGuard)).toBe(true);
  });
});

describe("internal routes refuse before they validate the body (S-13)", () => {
  let app: INestApplication | undefined;
  afterEach(async () => {
    if (app !== undefined) await app.close();
    app = undefined;
  });

  it("answers 401 for a missing, wrong or browser credential whatever the body", async () => {
    const consume = vi.fn();
    const sweep = vi.fn();
    @Module({
      controllers: [InternalRealtimeTicketController, InternalAccountLifecycleController],
      providers: [
        { provide: RealtimeTicketService, useValue: { consume, validate: consume } },
        { provide: AccountLifecycleService, useValue: { sweep } },
        { provide: APP_FILTER, useClass: ApiErrorFilter },
        { provide: APP_GUARD, useClass: RouteAudienceGuard },
      ],
    })
    class FixtureModule {}
    app = await NestFactory.create(FixtureModule, { logger: false, abortOnError: false });
    await app.listen(0, "127.0.0.1");
    const origin = await app.getUrl();
    const post = (path: string, headers: Record<string, string>, body: unknown) =>
      fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

    for (const path of [
      "/internal/realtime/tickets/consume",
      "/internal/realtime/tickets/validate",
      "/internal/account-lifecycle/sweep",
    ]) {
      for (const headers of [
        {},
        { authorization: "Bearer wrong" },
        { authorization: `Bearer ${SECRET}`, origin: "https://example.test" },
      ]) {
        for (const body of [{}, { nonsense: 1 }]) {
          const response = await post(path, headers, body);
          expect(response.status, `${path} ${JSON.stringify(headers)}`).toBe(401);
          expect(await response.text()).not.toContain("VALIDATION_FAILED");
        }
      }
    }
    // Authenticated with a bad body: validation still runs and answers 400.
    const bad = await post(
      "/internal/realtime/tickets/consume",
      { authorization: `Bearer ${SECRET}` },
      {},
    );
    expect(bad.status).toBe(400);
    expect(consume).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();
  });
});
