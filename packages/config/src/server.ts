import type { z } from "zod";
import {
  ConfigurationError,
  LOCAL_PORTS,
  baseEnvironmentSchema,
  portSchema,
  urlSchema,
} from "./environment.js";
import { readRawEnvironment } from "./raw-environment.js";
import type { AppEnvironment, LogLevel, NodeEnvironment } from "./environment.js";
import type { RawEnvironment } from "./raw-environment.js";

const infrastructureEnvironmentSchema = baseEnvironmentSchema.extend({
  DATABASE_URL: urlSchema,
  REDIS_URL: urlSchema,
});

const apiEnvironmentSchema = infrastructureEnvironmentSchema.extend({
  PORT: portSchema.optional(),
  API_PORT: portSchema.default(LOCAL_PORTS.api),
});

const engineEnvironmentSchema = infrastructureEnvironmentSchema.extend({
  PORT: portSchema.optional(),
  ENGINE_PORT: portSchema.default(LOCAL_PORTS.engine),
});

export interface RuntimeConfig {
  readonly appEnv: AppEnvironment;
  readonly nodeEnv: NodeEnvironment;
  readonly appVersion: string;
  readonly logLevel: LogLevel;
  readonly serviceName: "api" | "engine" | "worker";
}

export interface InfrastructureConfig {
  readonly database: Readonly<{ url: string }>;
  readonly redis: Readonly<{ url: string }>;
}

export interface ApiConfig extends RuntimeConfig, InfrastructureConfig {
  readonly serviceName: "api";
  readonly port: number;
}

export interface EngineConfig extends RuntimeConfig, InfrastructureConfig {
  readonly serviceName: "engine";
  readonly port: number;
}

export interface WorkerConfig extends RuntimeConfig, InfrastructureConfig {
  readonly serviceName: "worker";
}

function infrastructureConfig(parsed: z.output<typeof infrastructureEnvironmentSchema>) {
  return {
    appEnv: parsed.APP_ENV,
    nodeEnv: parsed.NODE_ENV,
    appVersion: parsed.APP_VERSION,
    logLevel: parsed.LOG_LEVEL,
    database: Object.freeze({ url: parsed.DATABASE_URL }),
    redis: Object.freeze({ url: parsed.REDIS_URL }),
  } as const;
}

export function loadApiConfig(environment?: RawEnvironment): ApiConfig {
  const result = apiEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("api", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    ...infrastructureConfig(parsed),
    serviceName: "api",
    port: parsed.PORT ?? parsed.API_PORT,
  });
}

export function loadEngineConfig(environment?: RawEnvironment): EngineConfig {
  const result = engineEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("engine", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    ...infrastructureConfig(parsed),
    serviceName: "engine",
    port: parsed.PORT ?? parsed.ENGINE_PORT,
  });
}

export function loadWorkerConfig(environment?: RawEnvironment): WorkerConfig {
  const result = infrastructureEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("worker", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    ...infrastructureConfig(parsed),
    serviceName: "worker",
  });
}
