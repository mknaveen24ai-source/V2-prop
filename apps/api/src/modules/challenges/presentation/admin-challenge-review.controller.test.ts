import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { SubmitChallengeReviewUseCase } from "../application/index.js";
import { DrizzleChallengeReviewQueryPersistence } from "../infrastructure/drizzle-challenge-review-query.persistence.js";
import { AdminChallengeReviewController } from "./admin-challenge-review.controller.js";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));
const attemptId = "81000000-0000-4000-8000-000000000001";
const adminId = "81000000-0000-4000-8000-000000000002";
const csrf = "a".repeat(32);
const principal = { subjectId: adminId, surface: "ADMIN", role: "ADMIN" };
const reads = { listAdminChallengeReviews: vi.fn(), getAdminChallengeReviewDetail: vi.fn() };
const reviews = { execute: vi.fn() };
const auth = { authenticate: vi.fn(), authorize: vi.fn() };
Reflect.defineMetadata(
  "design:paramtypes",
  [DrizzleChallengeReviewQueryPersistence, SubmitChallengeReviewUseCase, AdminAuthService],
  AdminChallengeReviewController,
);
@Module({
  controllers: [AdminChallengeReviewController],
  providers: [
    { provide: DrizzleChallengeReviewQueryPersistence, useValue: reads },
    { provide: SubmitChallengeReviewUseCase, useValue: reviews },
    { provide: AdminAuthService, useValue: auth },
  ],
})
class TestModule {}
const payload = {
  decision: "APPROVE",
  reason: "Qualification verified",
  idempotencyKey: "81000000-0000-4000-8000-000000000003",
};
const headers = {
  cookie: `pf_admin_access=token; pf_csrf=${csrf}`,
  origin: "http://localhost:3001",
  "x-csrf-token": csrf,
  "content-type": "application/json",
};

describe("Admin challenge review HTTP boundary", () => {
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
    auth.authenticate.mockResolvedValue(principal);
    auth.authorize.mockResolvedValue(undefined);
    reads.listAdminChallengeReviews.mockResolvedValue({
      items: [],
      pagination: { limit: 25, offset: 0, hasMore: false },
    });
    reads.getAdminChallengeReviewDetail.mockResolvedValue({
      attemptId,
      eligibilitySnapshot: { totalNetProfit: "123456789.12345678" },
      reviewHistory: [],
    });
    reviews.execute.mockResolvedValue({
      decision: "APPROVE",
      replayed: false,
      lifecycle: { basePublicNumber: 9007199254740993n, accountSize: "10000.12345678" },
    });
  });
  const get = (path = "", requestHeaders: Record<string, string> = headers) =>
    fetch(`${base}/api/v1/admin/challenge-reviews${path}`, { headers: requestHeaders });
  const post = (body: unknown = payload, requestHeaders: Record<string, string> = headers) =>
    fetch(`${base}/api/v1/admin/challenge-reviews/${attemptId}/decision`, {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify(body),
    });

  it("returns 401 without a session", async () => {
    expect((await get("", {})).status).toBe(401);
    expect(reads.listAdminChallengeReviews).not.toHaveBeenCalled();
  });
  it.each(["", `/${attemptId}`])("requires READ permission for %s", async (path) => {
    auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    expect((await get(path)).status).toBe(403);
    expect(auth.authorize).toHaveBeenCalledWith(principal, "CHALLENGE_REVIEW_READ");
  });
  it("returns the normal paginated envelope with validated filters", async () => {
    const response = await get("?status=HELD&search=trader%40example.test&limit=50&offset=25");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { items: [], pagination: { limit: 25 } },
      meta: { requestId: "unknown" },
    });
    expect(reads.listAdminChallengeReviews).toHaveBeenCalledWith({
      status: "HELD",
      search: "trader@example.test",
      limit: 50,
      offset: 25,
    });
  });
  it("returns snapshot strings and history without transformation", async () => {
    expect(await (await get(`/${attemptId}`)).json()).toMatchObject({
      data: { eligibilitySnapshot: { totalNetProfit: "123456789.12345678" }, reviewHistory: [] },
    });
  });
  it("serializes the lifecycle BigInt public number exactly after a committed decision", async () => {
    const response = await post();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      data: {
        lifecycle: {
          basePublicNumber: "9007199254740993",
          accountSize: "10000.12345678",
        },
      },
    });
  });
  it("requires DECIDE permission", async () => {
    auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    expect((await post()).status).toBe(403);
    expect(auth.authorize).toHaveBeenCalledWith(principal, "CHALLENGE_REVIEW_DECIDE");
    expect(reviews.execute).not.toHaveBeenCalled();
  });
  it.each([undefined, "invalid"])("rejects missing or invalid CSRF %s", async (token) => {
    const value: Record<string, string> = { ...headers };
    delete value["x-csrf-token"];
    if (token) value["x-csrf-token"] = token;
    expect((await post(payload, value)).status).toBe(403);
    expect(reviews.execute).not.toHaveBeenCalled();
  });
  it("rejects an untrusted origin", async () => {
    expect((await post(payload, { ...headers, origin: "https://untrusted.test" })).status).toBe(
      403,
    );
  });
  it.each(["APPROVE", "HOLD", "REJECT"])(
    "delegates %s with actor from principal",
    async (decision) => {
      expect((await post({ ...payload, decision, notes: "Internal note" })).status).toBe(201);
      expect(reviews.execute).toHaveBeenCalledWith({
        ...payload,
        decision,
        notes: "Internal note",
        attemptId,
        adminId,
        requireFenceForMapped: true,
      });
    },
  );
  it("passes the versioned fence to the use case and keeps filters typed", async () => {
    const fenced = {
      ...payload,
      expectedAttemptVersion: "7",
      expectedPhaseNumber: 1,
      expectedLifecycleVersion: "12",
    };
    expect((await post(fenced)).status).toBe(201);
    expect(reviews.execute).toHaveBeenCalledWith({
      ...payload,
      attemptId,
      adminId,
      requireFenceForMapped: true,
      expected: { attemptVersion: "7", phaseNumber: 1, lifecycleVersion: "12" },
    });
  });
  it.each([
    { ...payload, expectedAttemptVersion: "7" },
    { ...payload, expectedPhaseNumber: 1 },
    { ...payload, expectedLifecycleVersion: "12" },
    { ...payload, expectedAttemptVersion: "07", expectedPhaseNumber: 1 },
    { ...payload, expectedAttemptVersion: "7", expectedPhaseNumber: 5 },
  ])("refuses a malformed version fence %#", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(reviews.execute).not.toHaveBeenCalled();
  });
  it("accepts the Phase 8 queue filters", async () => {
    const challengeId = "81000000-0000-4000-8000-000000000009";
    expect(
      (await get(`?status=PASSED&plan=TWO_STEP&phaseNumber=2&challengeId=${challengeId}`)).status,
    ).toBe(200);
    expect(reads.listAdminChallengeReviews).toHaveBeenCalledWith({
      status: "PASSED",
      plan: "TWO_STEP",
      phaseNumber: 2,
      challengeId,
      limit: 25,
      offset: 0,
    });
  });
  it.each([
    { ...payload, adminId: "spoofed" },
    { ...payload, status: "PASSED" },
    { ...payload, decision: "PASS" },
    { ...payload, reason: " " },
    { ...payload, idempotencyKey: "bad" },
  ])("rejects invalid or spoofed payload %#", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(reviews.execute).not.toHaveBeenCalled();
  });
  it.each([
    "status=ACTIVE",
    "plan=THREE_STEP",
    "phaseNumber=5",
    "limit=101",
    "offset=-1",
    "unexpected=value",
  ])("rejects query %s", async (query) => {
    expect((await get(`?${query}`)).status).toBe(400);
  });
  it.each(["CHALLENGE_ATTEMPT_NOT_REVIEWABLE", "STATE_CONFLICT", "IDEMPOTENCY_CONFLICT"])(
    "preserves conflict %s",
    async (code) => {
      reviews.execute.mockRejectedValue(Object.assign(new Error("Conflict"), { code }));
      expect((await post()).status).toBe(409);
    },
  );
  it("returns 404 for absent review", async () => {
    reads.getAdminChallengeReviewDetail.mockRejectedValue(
      Object.assign(new Error("Missing"), { code: "CHALLENGE_REVIEW_NOT_FOUND" }),
    );
    expect((await get(`/${attemptId}`)).status).toBe(404);
  });
});
