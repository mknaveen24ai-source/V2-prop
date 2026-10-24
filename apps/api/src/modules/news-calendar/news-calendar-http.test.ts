import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from "vitest";
vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));
import { ManualNewsCalendar } from "@propfirm/database";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { AdminAuthService, AdminAuthorizationError } from "../auth/admin/index.js";
import { NewsCalendarController } from "./news-calendar.controller.js";
const actor = randomUUID(),
  week = "2026-10-12T00:00:00.000Z";
let surface = "ADMIN",
  role = "ADMIN";
const auth = {
  authenticate: vi.fn(() =>
    Promise.resolve({ surface, role, subjectId: actor, sessionId: randomUUID() }),
  ),
  authorize: vi.fn(() => Promise.resolve()),
  consumeReauthProof: vi.fn((proof: string) =>
    proof === "valid" ? Promise.resolve() : Promise.reject(new Error("ADMIN_REAUTH_PROOF_INVALID")),
  ),
};
const service = {
  list: vi.fn(() => Promise.resolve([])),
  upcoming: vi.fn(() => Promise.resolve([])),
  save: vi.fn(() => Promise.resolve({ version: "1" })),
  review: vi.fn(() => Promise.resolve({ version: "1" })),
  history: vi.fn(() => Promise.resolve([])),
  publish: vi.fn(() => Promise.resolve({ version: "1" })),
};
@Module({
  controllers: [NewsCalendarController],
  providers: [
    { provide: AdminAuthService, useValue: auth },
    { provide: ManualNewsCalendar, useValue: service },
  ],
})
class Fixture {}
const csrf = "c".repeat(32),
  headers = {
    "content-type": "application/json",
    cookie: `pf_admin_access=admin; pf_csrf=${csrf}`,
    origin: "http://localhost:3001",
    "x-csrf-token": csrf,
    "x-admin-reauth-proof": "valid",
  };
const draft = { weekStart: week, version: null, events: [], reason: "Manual schedule review" };
const publication = {
  version: "1",
  contentHash: "a".repeat(64),
  confirm: true,
  reason: "Reviewed exact UTC schedule",
};
describe("MANUAL-NEWS-001 Admin HTTP security", () => {
  let app: INestApplication, url: string;
  beforeAll(async () => {
    app = await NestFactory.create(Fixture, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    surface = "ADMIN";
    role = "ADMIN";
    auth.authorize.mockResolvedValue(undefined);
    service.publish.mockResolvedValue({ version: "1" });
  });
  function post(path: string, body: unknown, h: Record<string, string> = headers) {
    return fetch(`${url}/api/v1/admin/news-calendar${path}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    });
  }
  it("allows one permissioned Admin to draft, review and publish with scoped reauthentication", async () => {
    expect((await post("/draft", draft)).status).toBe(201);
    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ADMIN" }),
      "NEWS_CALENDAR_MANAGE",
    );
    expect(service.save).toHaveBeenCalledWith(draft, actor, expect.any(Function));
    expect((await post(`/${week}/publish`, publication)).status).toBe(201);
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "valid",
      expect.objectContaining({ subjectId: actor }),
      "NEWS_CALENDAR_PUBLISH",
    );
    expect(service.publish).toHaveBeenCalledWith(week, publication, actor, expect.any(Function));
  });
  it("authenticates and permission-checks list and review reads", async () => {
    expect((await fetch(`${url}/api/v1/admin/news-calendar`, { headers })).status).toBe(200);
    expect(
      (await fetch(`${url}/api/v1/admin/news-calendar/${week}/review`, { headers })).status,
    ).toBe(200);
    expect(auth.authorize).toHaveBeenCalledWith(expect.anything(), "NEWS_CALENDAR_READ");
  });
  it.each(["TRADER", "SUPPORT"])("rejects %s credentials", async (s) => {
    surface = s;
    role = s === "TRADER" ? "TRADER" : "SUPPORT_AGENT";
    expect((await post("/draft", draft)).status).toBe(403);
    expect(service.save).not.toHaveBeenCalled();
  });
  it("rejects missing Admin cookies", async () => {
    expect(
      (
        await post("/draft", draft, {
          ...headers,
          cookie: `pf_trader_access=trader; pf_csrf=${csrf}`,
        })
      ).status,
    ).toBe(401);
    expect(service.save).not.toHaveBeenCalled();
  });
  it("rejects a permissionless Admin", async () => {
    auth.authorize.mockRejectedValue(new AdminAuthorizationError("Denied"));
    expect((await post("/draft", draft)).status).toBe(403);
    expect(service.save).not.toHaveBeenCalled();
  });
  it.each([
    { ...headers, origin: "https://untrusted.example" },
    { ...headers, "x-csrf-token": "bad" },
  ])("rejects invalid Origin or CSRF", async (h) => {
    expect((await post("/draft", draft, h)).status).toBe(403);
    expect(service.save).not.toHaveBeenCalled();
  });
  it.each([undefined, "invalid"])(
    "rejects missing or invalid publication proof: %s",
    async (proof) => {
      const h: Record<string, string> = { ...headers };
      if (proof) h["x-admin-reauth-proof"] = proof;
      else delete h["x-admin-reauth-proof"];
      expect((await post(`/${week}/publish`, publication, h)).status).toBe(401);
      expect(service.publish).not.toHaveBeenCalled();
    },
  );
  it.each([
    { ...draft, weekStart: "2026-10-13T00:00:00.000Z" },
    {
      ...draft,
      events: [
        {
          id: randomUUID(),
          title: "Event",
          currency: "USD",
          impact: "HIGH",
          scheduledAt: "2026-10-14T12:00:00",
          status: "SCHEDULED",
        },
      ],
    },
    { ...draft, actorId: actor },
  ])("rejects invalid week, timezone or extra fields", async (body) => {
    expect((await post("/draft", body)).status).toBe(400);
    expect(service.save).not.toHaveBeenCalled();
  });
  it("rejects publication without explicit confirmation", async () => {
    expect((await post(`/${week}/publish`, { ...publication, confirm: false })).status).toBe(400);
    expect(service.publish).not.toHaveBeenCalled();
  });
  it("returns version conflicts without SQL details", async () => {
    service.publish.mockRejectedValue(new Error("NEWS_VERSION_CONFLICT"));
    const r = await post(`/${week}/publish`, publication);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { code: "NEWS_VERSION_CONFLICT" } });
  });
});
