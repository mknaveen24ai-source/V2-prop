import "reflect-metadata";
import { request as httpRequest } from "node:http";
import { Body, Controller, Module, Post, Req } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { loadApiConfig } from "@propfirm/config/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { submitKycSchema } from "../../modules/compliance/presentation/kyc-api.schemas.js";
import {
  KYC_DOCUMENT_MAX_BASE64_CHARACTERS,
  KYC_DOCUMENT_MAX_BYTES,
  KYC_UPLOAD_MAX_TRANSPORT_BYTES,
} from "../../modules/compliance/domain/kyc-upload-limits.js";
import { ZodValidationPipe } from "./zod-validation.pipe.js";
import { configureKycUploadTransport } from "./kyc-upload-transport.js";

const csrf = "a".repeat(32);
const authenticate = vi.fn((access: string) => {
  if (access !== "valid") return Promise.reject(new Error("SESSION_INVALID"));
  return Promise.resolve({} as never);
});
let completed = 0;
@Controller()
class FixtureController {
  @Post("kyc/:caseId/submissions")
  submit(
    @Body(new ZodValidationPipe(submitKycSchema)) input: { documents: { base64: string }[] },
    @Req() request: { rawBody: Buffer },
  ) {
    completed++;
    return {
      documents: input.documents.map((document) => document.base64.length),
      rawBytes: request.rawBody.length,
    };
  }
  @Post("ordinary")
  ordinary(@Body() input: unknown) {
    return input;
  }
  @Post("provider")
  provider(@Req() request: { rawBody: Buffer }) {
    return { raw: request.rawBody.toString("utf8") };
  }
}
@Module({ controllers: [FixtureController] })
class FixtureModule {}

describe("KYC parser registration on real HTTP transport", () => {
  let app: NestExpressApplication;
  let url: string;
  let headers: Record<string, string>;
  let csrfCookieName: string;
  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(FixtureModule, {
      logger: false,
      rawBody: true,
      bodyParser: false,
    });
    app.setGlobalPrefix("api/v1");
    const config = loadApiConfig();
    csrfCookieName = config.cookies.csrfCookieName;
    configureKycUploadTransport(
      app,
      { ...config, corsAllowedOrigins: ["https://trader.example.test"] },
      { authenticate },
    );
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
    headers = {
      "content-type": "application/json",
      origin: "https://trader.example.test",
      "x-csrf-token": csrf,
      cookie: `pf_trader_access=valid; ${config.cookies.csrfCookieName}=${csrf}`,
    };
  });
  afterAll(async () => {
    await app.close();
  });

  it("accepts three maximum 10 MiB documents before the ordinary 100 KiB parser", async () => {
    const bytes = Buffer.alloc(KYC_DOCUMENT_MAX_BYTES, 1);
    bytes.set([0xff, 0xd8, 0xff]);
    const base64 = bytes.toString("base64");
    expect(base64.length).toBe(13_981_016);
    const body = JSON.stringify({
      firstName: "Ada",
      lastName: "Lovelace",
      dateOfBirth: "1990-01-01",
      residentialAddress: "1 Private Street",
      countryCode: "CH",
      phone: "+15551234567",
      documents: ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"].map((kind) => ({
        kind,
        contentType: "image/jpeg",
        base64,
      })),
    });
    const response = await fetch(
      `${url}/api/v1/kyc/51000000-0000-4000-8000-000000000003/submissions`,
      { method: "POST", headers, body },
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      documents: Array(3).fill(KYC_DOCUMENT_MAX_BASE64_CHARACTERS),
      rawBytes: Buffer.byteLength(body),
    });
  }, 15_000);

  it("retains the ordinary API 100 KiB limit", async () => {
    const response = await fetch(`${url}/api/v1/ordinary`, {
      method: "POST",
      headers,
      body: JSON.stringify({ value: "a".repeat(102_400) }),
    });
    expect(response.status).toBe(413);
  });
  it("preserves exact raw callback bodies for JSON and URL encoded signatures", async () => {
    for (const [contentType, body] of [
      ["application/json", '{ "b": 2, "a": 1 }'],
      ["application/x-www-form-urlencoded", "b=2&a=%2B1"],
    ]) {
      const response = await fetch(`${url}/api/v1/provider`, {
        method: "POST",
        headers: { "content-type": contentType! },
        body: body!,
      });
      expect(await response.json()).toEqual({ raw: body });
    }
  });
  it.each([
    [{ cookie: `pf_admin_access=valid; pf_trader_csrf=${csrf}` }, 401],
    [{ cookie: `pf_trader_access=revoked; pf_trader_csrf=${csrf}` }, 401],
    [{ origin: "https://evil.example.test" }, 403],
    [{ "x-csrf-token": "incorrect" }, 403],
  ])(
    "rejects unauthenticated or forbidden payloads before JSON parsing %#",
    async (override, status) => {
      const before = completed;
      const response = await fetch(
        `${url}/api/v1/kyc/51000000-0000-4000-8000-000000000003/submissions`,
        {
          method: "POST",
          headers: {
            ...headers,
            ...override,
            ...("cookie" in override
              ? { cookie: override.cookie.replace("pf_trader_csrf", csrfCookieName) }
              : {}),
          },
          body: "{".repeat(150_000),
        },
      );
      expect(response.status).toBe(status);
      expect(completed).toBe(before);
    },
  );
  it("rejects an oversized Content-Length before authenticating or consuming its body", async () => {
    const before = authenticate.mock.calls.length;
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${url}/api/v1/kyc/51000000-0000-4000-8000-000000000003/submissions`,
        {
          method: "POST",
          headers: { ...headers, "content-length": String(KYC_UPLOAD_MAX_TRANSPORT_BYTES + 1) },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
          request.destroy();
        },
      );
      request.on("error", reject);
      request.flushHeaders();
    });
    expect(status).toBe(413);
    expect(authenticate.mock.calls.length).toBe(before);
  });
  it("returns 413 for authenticated oversized chunked bodies", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${url}/api/v1/kyc/51000000-0000-4000-8000-000000000003/submissions`,
        { method: "POST", headers: { ...headers, "transfer-encoding": "chunked" } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      request.end("a".repeat(KYC_UPLOAD_MAX_TRANSPORT_BYTES + 1));
    });
    expect(status).toBe(413);
  }, 15_000);
  it("fails closed when the authentication authority fails", async () => {
    authenticate.mockRejectedValueOnce(
      Object.assign(new Error("private database detail"), { code: "ECONNREFUSED" }),
    );
    const response = await fetch(
      `${url}/api/v1/kyc/51000000-0000-4000-8000-000000000003/submissions`,
      { method: "POST", headers, body: "{" },
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private database detail");
  });
});
