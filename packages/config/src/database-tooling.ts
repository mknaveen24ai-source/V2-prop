import { z } from "zod";
import { APP_ENVIRONMENTS, ConfigurationError } from "./environment.js";
import { readRawEnvironment } from "./raw-environment.js";
import type { AppEnvironment } from "./environment.js";
import type { RawEnvironment } from "./raw-environment.js";

const postgresUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "postgres:" || protocol === "postgresql:";
  });

const databaseToolingEnvironmentSchema = z.object({
  APP_ENV: z.enum(APP_ENVIRONMENTS),
  DATABASE_URL: postgresUrlSchema,
  ALLOW_DESTRUCTIVE_TEST_DATABASE: z.enum(["true", "false"]).default("false"),
  MIGRATION_MODE: z.enum(["check", "apply"]),
  MIGRATION_DEPLOYMENT_CONTEXT: z.enum(APP_ENVIRONMENTS),
  // DB-03: how long a migration run waits for a concurrent runner's advisory lock.
  MIGRATION_LOCK_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(3_600).default(120),
});

export type MigrationMode = "check" | "apply";

export interface DatabaseToolingConfig {
  readonly appEnv: AppEnvironment;
  readonly databaseUrl: string;
  readonly allowDestructiveTestDatabase: boolean;
  readonly migrationMode: MigrationMode;
  readonly migrationDeploymentContext: AppEnvironment;
  readonly migrationLockTimeoutSeconds: number;
}

export function loadDatabaseToolingConfig(environment?: RawEnvironment): DatabaseToolingConfig {
  const result = databaseToolingEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("database tooling", result.error.issues);
  }

  if (result.data.MIGRATION_DEPLOYMENT_CONTEXT !== result.data.APP_ENV) {
    throw new ConfigurationError("database tooling", [
      {
        code: "custom",
        path: ["MIGRATION_DEPLOYMENT_CONTEXT"],
        message: "Migration deployment context must match APP_ENV",
      },
    ]);
  }

  return Object.freeze({
    appEnv: result.data.APP_ENV,
    databaseUrl: result.data.DATABASE_URL,
    allowDestructiveTestDatabase: result.data.ALLOW_DESTRUCTIVE_TEST_DATABASE === "true",
    migrationMode: result.data.MIGRATION_MODE,
    migrationDeploymentContext: result.data.MIGRATION_DEPLOYMENT_CONTEXT,
    migrationLockTimeoutSeconds: result.data.MIGRATION_LOCK_TIMEOUT_SECONDS,
  });
}
