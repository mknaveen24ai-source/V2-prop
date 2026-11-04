import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { AccountLifecycleService } from "./account-lifecycle-service.js";
import { InternalAccountLifecycleController } from "./internal-account-lifecycle.controller.js";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({ internal: { authSecret: "lifecycle-internal-test-secret" } }),
}));
const lifecycle = { sweep: vi.fn() };
Reflect.defineMetadata(
  "design:paramtypes",
  [AccountLifecycleService],
  InternalAccountLifecycleController,
);
@Module({
  controllers: [InternalAccountLifecycleController],
  providers: [{ provide: AccountLifecycleService, useValue: lifecycle }],
})
class TestModule {}

const summary = {
  examined: 2,
  terminalized: 1,
  expiryMaterialized: 0,
  expiryAlreadyRecorded: 0,
  extendedOrRenewed: 1,
  holdReleased: 0,
  alreadyTerminal: 0,
  skippedLocked: 0,
  unresolvedCoverage: 0,
  failed: 0,
  maxLagSeconds: 3,
  more: false,
};

describe("Internal account lifecycle sweep HTTP boundary", () => {
  let app: INestApplication;
  let base: string;
  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.resetAllMocks();
    lifecycle.sweep.mockResolvedValue(summary);
  });
  const post = (
    body: unknown = { limit: 10 },
    headers: Record<string, string> = { authorization: "Bearer lifecycle-internal-test-secret" },
  ) =>
    fetch(`${base}/api/v1/internal/account-lifecycle/sweep`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  it.each([
    {},
    { authorization: "Bearer wrong-secret" },
    { authorization: "Bearer lifecycle-internal-test-secret", origin: "http://localhost:3000" },
  ])("rejects unauthenticated or browser requests", async (headers) => {
    expect((await post({ limit: 10 }, headers)).status).toBe(401);
    expect(lifecycle.sweep).not.toHaveBeenCalled();
  });

  it.each([{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: "5" }, { limit: 5, extra: 1 }])(
    "rejects invalid body %j",
    async (body) => {
      expect((await post(body)).status).toBe(400);
      expect(lifecycle.sweep).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ limit: 1 }, 1],
    [{ limit: 100 }, 100],
    [{}, 50],
  ])("accepts %j and sweeps with limit %i", async (body, limit) => {
    const response = await post(body);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: summary });
    expect(lifecycle.sweep).toHaveBeenCalledExactlyOnceWith(limit);
  });

  it("returns counts only", async () => {
    lifecycle.sweep.mockResolvedValue({ ...summary, maxLagSeconds: null, more: true });
    const body = (await (await post()).json()) as { data: Record<string, unknown> };
    for (const value of Object.values(body.data))
      expect(typeof value === "number" || typeof value === "boolean" || value === null).toBe(true);
  });
});
