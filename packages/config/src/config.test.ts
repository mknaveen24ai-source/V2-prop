import { describe, expect, it } from "vitest";
import { ConfigurationError, LOCAL_PORTS } from "./environment.js";
import { loadWebConfig } from "./public.js";
import { loadApiConfig, loadEngineConfig, loadWorkerConfig } from "./server.js";
import type { RawEnvironment } from "./raw-environment.js";

const BASE_ENVIRONMENT = {
  APP_ENV: "local",
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
  REDIS_URL: "redis://localhost:6380",
} satisfies RawEnvironment;

describe("typed runtime configuration", () => {
  it("loads canonical local ports for server runtimes", () => {
    expect(loadApiConfig(BASE_ENVIRONMENT).port).toBe(LOCAL_PORTS.api);
    expect(loadEngineConfig(BASE_ENVIRONMENT).port).toBe(LOCAL_PORTS.engine);
    expect(loadWorkerConfig(BASE_ENVIRONMENT).serviceName).toBe("worker");
  });

  it("exposes only public frontend configuration", () => {
    const config = loadWebConfig({
      APP_ENV: "staging",
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "https://api.staging.example.test",
    });

    expect(config).toEqual({
      appEnv: "staging",
      nodeEnv: "production",
      appVersion: "development",
      apiUrl: "https://api.staging.example.test",
      port: LOCAL_PORTS.web,
      surface: "web",
    });
    expect("database" in config).toBe(false);
  });

  it("rejects non-canonical application environments without exposing values", () => {
    expect(() => loadApiConfig({ ...BASE_ENVIRONMENT, APP_ENV: "development" })).toThrow(
      ConfigurationError,
    );
  });

  it("rejects invalid infrastructure URLs", () => {
    expect(() => loadApiConfig({ ...BASE_ENVIRONMENT, DATABASE_URL: "not-a-url" })).toThrow(
      "Invalid api configuration: DATABASE_URL",
    );
  });
});
