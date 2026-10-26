import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { PrivacyService } from "../infrastructure/privacy.service.js";
import { TraderPrivacyController } from "./trader-privacy.controller.js";

/** Review L-5: the export download is a personal-data file and must never be cached. */
describe("trader privacy download response", () => {
  const subjectId = randomUUID();
  const exportId = randomUUID();
  const zip = Buffer.from("PK-fixture-archive-bytes");
  const downloadExport = vi.fn(() => Promise.resolve({ bytes: zip, fileName: "export.zip" }));
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const auth = {
      authenticate: vi.fn(() =>
        Promise.resolve({
          subjectId,
          sessionId: randomUUID(),
          surface: "TRADER",
          role: "TRADER",
          tokenVersion: 1n,
        }),
      ),
      rateLimitRequest: vi.fn(() => Promise.resolve()),
    };
    // Vitest transpilation does not emit the constructor metadata of the production build.
    Reflect.defineMetadata(
      "design:paramtypes",
      [PrivacyService, TraderAuthService],
      TraderPrivacyController,
    );
    @Module({
      controllers: [TraderPrivacyController],
      providers: [
        { provide: PrivacyService, useValue: { downloadExport } },
        { provide: TraderAuthService, useValue: auth },
      ],
    })
    class PrivacyFixtureModule {}
    app = await NestFactory.create(PrivacyFixtureModule, { logger: false });
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  it("returns the ZIP with Cache-Control: no-store and as an attachment", async () => {
    const response = await fetch(`${baseUrl}/privacy/exports/${exportId}/download`, {
      headers: { cookie: "pf_trader_access=fixture-access-token" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="export.zip"');
    expect(Buffer.from(await response.arrayBuffer()).equals(zip)).toBe(true);
    expect(downloadExport).toHaveBeenCalledWith(subjectId, exportId, expect.anything());
  });
});
