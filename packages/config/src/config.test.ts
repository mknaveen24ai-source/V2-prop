import { describe, expect, it } from "vitest";
import { loadDatabaseToolingConfig } from "./database-tooling.js";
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

const DATABASE_TOOLING_ENVIRONMENT = {
  APP_ENV: "local",
  DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
  MIGRATION_MODE: "apply",
  MIGRATION_DEPLOYMENT_CONTEXT: "local",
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

  it("loads only the database settings required by migration and test tooling", () => {
    expect(loadDatabaseToolingConfig(DATABASE_TOOLING_ENVIRONMENT)).toEqual({
      appEnv: "local",
      databaseUrl: BASE_ENVIRONMENT.DATABASE_URL,
      allowDestructiveTestDatabase: false,
      migrationMode: "apply",
      migrationDeploymentContext: "local",
    });
  });

  it("rejects non-PostgreSQL database tooling URLs", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        APP_ENV: "test",
        DATABASE_URL: "redis://localhost:6380",
        MIGRATION_MODE: "apply",
        MIGRATION_DEPLOYMENT_CONTEXT: "test",
      }),
    ).toThrow("Invalid database tooling configuration: DATABASE_URL");
  });

  it.each(["local", "test", "staging"] as const)(
    "allows migration apply in the matching %s deployment context",
    (appEnv) => {
      expect(
        loadDatabaseToolingConfig({
          APP_ENV: appEnv,
          DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
          MIGRATION_MODE: "apply",
          MIGRATION_DEPLOYMENT_CONTEXT: appEnv,
        }),
      ).toMatchObject({
        appEnv,
        migrationMode: "apply",
        migrationDeploymentContext: appEnv,
      });
    },
  );

  it("rejects a migration deployment context that does not match APP_ENV", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        ...DATABASE_TOOLING_ENVIRONMENT,
        MIGRATION_DEPLOYMENT_CONTEXT: "staging",
      }),
    ).toThrow("Invalid database tooling configuration: MIGRATION_DEPLOYMENT_CONTEXT");
  });

  it("rejects production migration tooling without explicit production context", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        APP_ENV: "production",
        DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
        MIGRATION_MODE: "apply",
      }),
    ).toThrow("Invalid database tooling configuration: MIGRATION_DEPLOYMENT_CONTEXT");
  });

  it("accepts production apply only with explicit matching production context", () => {
    expect(
      loadDatabaseToolingConfig({
        APP_ENV: "production",
        DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
        MIGRATION_MODE: "apply",
        MIGRATION_DEPLOYMENT_CONTEXT: "production",
      }),
    ).toMatchObject({
      appEnv: "production",
      migrationMode: "apply",
      migrationDeploymentContext: "production",
    });
  });

  it("rejects an invalid migration mode", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        ...DATABASE_TOOLING_ENVIRONMENT,
        MIGRATION_MODE: "deploy",
      }),
    ).toThrow("Invalid database tooling configuration: MIGRATION_MODE");
  });
});
