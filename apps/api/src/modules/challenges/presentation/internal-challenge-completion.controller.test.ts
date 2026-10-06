import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { RequestChallengeCompletionReviewUseCase } from "../application/index.js";
import { InternalChallengeCompletionController } from "./internal-challenge-completion.controller.js";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({ internal: { authSecret: "qualification-internal-test-secret" } }),
}));
const attemptId = "82000000-0000-4000-8000-000000000001";
const completion = { execute: vi.fn() };
Reflect.defineMetadata(
  "design:paramtypes",
  [RequestChallengeCompletionReviewUseCase],
  InternalChallengeCompletionController,
);
@Module({
  controllers: [InternalChallengeCompletionController],
  providers: [{ provide: RequestChallengeCompletionReviewUseCase, useValue: completion }],
})
class TestModule {}

describe("Internal completion evaluation HTTP boundary", () => {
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
    completion.execute.mockResolvedValue({
      type: "NOT_ELIGIBLE",
      reasons: ["CONSISTENCY_NOT_COMPLIANT"],
    });
  });
  const post = (
    id = attemptId,
    headers: Record<string, string> = {
      authorization: "Bearer qualification-internal-test-secret",
    },
  ) =>
    fetch(`${base}/api/v1/internal/challenges/attempts/${id}/evaluate-completion`, {
      method: "POST",
      headers,
    });

  it.each([
    {},
    { authorization: "Bearer wrong-secret" },
    { authorization: "Bearer qualification-internal-test-secret", origin: "http://localhost:3000" },
  ])("rejects unauthenticated or browser requests", async (headers) => {
    expect((await post(attemptId, headers)).status).toBe(401);
    expect(completion.execute).not.toHaveBeenCalled();
  });
  it("validates attempt identity", async () => {
    expect((await post("invalid")).status).toBe(400);
    expect(completion.execute).not.toHaveBeenCalled();
  });
  it.each([
    "NOT_ELIGIBLE",
    "REQUESTED",
    "REPLAYED",
    "UNRESOLVED_DEADLINE_TIE",
    "UNRESOLVED_TERMINAL_BREACH_TIE",
  ])("delegates %s to the authoritative use case", async (type) => {
    completion.execute.mockResolvedValue({
      type,
      eligibilitySnapshot: { privateEvidence: "not-returned" },
    });
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: { type } });
    expect(completion.execute).toHaveBeenCalledExactlyOnceWith(attemptId);
  });
});
