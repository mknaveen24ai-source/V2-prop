import { z } from "zod";

export const APP_ENVIRONMENTS = ["local", "test", "staging", "production"] as const;
export const NODE_ENVIRONMENTS = ["development", "test", "production"] as const;
export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace"] as const;

export const LOCAL_PORTS = Object.freeze({
  web: 3000,
  admin: 3001,
  support: 3002,
  api: 4000,
  engine: 4100,
  apiMetrics: 4001,
  engineMetrics: 4101,
  workerHealth: 4200,
  postgres: 5433,
  redis: 6380,
});

export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];
export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];

export const baseEnvironmentSchema = z.object({
  APP_ENV: z.enum(APP_ENVIRONMENTS),
  NODE_ENV: z.enum(NODE_ENVIRONMENTS),
  APP_VERSION: z.string().trim().min(1).default("development"),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
});

export const portSchema = z.coerce.number().int().min(1).max(65_535);
export const urlSchema = z.string().url();

export class ConfigurationError extends Error {
  override readonly name = "ConfigurationError";
  /** Issue messages (never values) keyed `field: message`, for operators and tests. */
  readonly issueMessages: readonly string[];

  constructor(serviceName: string, issues: readonly z.ZodIssue[]) {
    const fields = [...new Set(issues.map((issue) => issue.path.join(".") || "environment"))];
    super(`Invalid ${serviceName} configuration: ${fields.join(", ")}`);
    this.issueMessages = issues.map(
      (issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`,
    );
  }
}
