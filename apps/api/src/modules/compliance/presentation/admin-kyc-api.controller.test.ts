import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));

import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { DrizzleKycService } from "../infrastructure/index.js";
import { AdminKycApiController } from "./admin-kyc-api.controller.js";

/** KYC-FILES-B: an identity-document download must never be cached by a browser or proxy. */
describe("admin KYC document download response", () => {
  const document = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const auth = {
      authenticate: vi.fn(() =>
        Promise.resolve({
          subjectId: randomUUID(),
          sessionId: randomUUID(),
          surface: "ADMIN",
          role: "SUPER_ADMIN",
          tokenVersion: 1n,
        }),
      ),
      authorize: vi.fn(() => Promise.resolve()),
    };
    const kyc = {
      readAuthorizedDocument: vi.fn(() =>
        Promise.resolve({ bytes: document, contentType: "image/jpeg", filename: "selfie.jpg" }),
      ),
    };
    // Vitest transpilation does not emit the constructor metadata of the production build.
    Reflect.defineMetadata(
      "design:paramtypes",
      [DrizzleKycService, AdminAuthService],
      AdminKycApiController,
    );
    @Module({
      controllers: [AdminKycApiController],
      providers: [
        { provide: DrizzleKycService, useValue: kyc },
        { provide: AdminAuthService, useValue: auth },
      ],
    })
    class KycFixtureModule {}
    app = await NestFactory.create(KycFixtureModule, { logger: false });
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  it("returns the file as an attachment with Cache-Control: no-store", async () => {
    const response = await fetch(`${baseUrl}/admin/kyc/document-access/${randomUUID()}`, {
      headers: { cookie: "pf_admin_access=fixture-access-token" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="selfie.jpg"');
    expect(Buffer.from(await response.arrayBuffer()).equals(document)).toBe(true);
  });
});
