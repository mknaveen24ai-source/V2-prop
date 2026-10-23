import type { INestApplication } from "@nestjs/common";
import { SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import type { ApiConfig } from "@propfirm/config/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiDocumentationEnabled, configureApiApplication } from "./application.js";

function applicationHarness() {
  const express = { set: vi.fn(), disable: vi.fn() };
  const app = {
    setGlobalPrefix: vi.fn(),
    enableShutdownHooks: vi.fn(),
    enableCors: vi.fn(),
    use: vi.fn(),
    getHttpAdapter: () => ({ getInstance: () => express }),
  } as unknown as INestApplication;
  return { app, express };
}

const DOCUMENT = { openapi: "3.0.0", paths: {} } as OpenAPIObject;

afterEach(() => vi.restoreAllMocks());

describe("API application production exposure", () => {
  it.each([
    ["local", true],
    ["test", true],
    ["staging", false],
    ["production", false],
  ] as const)("sets documentation exposure for %s", (appEnv, expected) => {
    expect(apiDocumentationEnabled({ appEnv })).toBe(expected);
  });

  it.each([
    ["test", 1],
    ["staging", 0],
    ["production", 0],
  ] as const)("mounts Swagger endpoints in %s %s times", (appEnv, expectedCalls) => {
    const { app, express } = applicationHarness();
    vi.spyOn(SwaggerModule, "createDocument").mockReturnValue(DOCUMENT);
    const setup = vi.spyOn(SwaggerModule, "setup").mockImplementation(() => undefined);

    expect(
      configureApiApplication(app, {
        appEnv,
        trustedProxyHops: 0,
        corsAllowedOrigins: ["https://trader.example.test"],
      } as unknown as ApiConfig),
    ).toBe(DOCUMENT);
    expect(setup).toHaveBeenCalledTimes(expectedCalls);
    expect(express.disable).toHaveBeenCalledWith("x-powered-by");
  });
});
