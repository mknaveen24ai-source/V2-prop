import {
  ConfigurationError,
  LOCAL_PORTS,
  baseEnvironmentSchema,
  portSchema,
  urlSchema,
} from "./environment.js";
import { readRawEnvironment } from "./raw-environment.js";
import type { AppEnvironment, NodeEnvironment } from "./environment.js";
import type { RawEnvironment } from "./raw-environment.js";
import { loadPublicRealtimeConfig } from "./public-realtime.js";
export { loadPublicRealtimeConfig } from "./public-realtime.js";

const publicBaseSchema = baseEnvironmentSchema.extend({
  NEXT_PUBLIC_API_URL: urlSchema,
});

const webEnvironmentSchema = publicBaseSchema.extend({
  PORT: portSchema.optional(),
  WEB_PORT: portSchema.default(LOCAL_PORTS.web),
});

const adminEnvironmentSchema = publicBaseSchema.extend({
  PORT: portSchema.optional(),
  ADMIN_PORT: portSchema.default(LOCAL_PORTS.admin),
});

const supportEnvironmentSchema = publicBaseSchema.extend({
  PORT: portSchema.optional(),
  SUPPORT_PORT: portSchema.default(LOCAL_PORTS.support),
});

export interface PublicFrontendConfig {
  readonly appEnv: AppEnvironment;
  readonly nodeEnv: NodeEnvironment;
  readonly appVersion: string;
  readonly apiUrl: string;
  readonly port: number;
  readonly surface: "web" | "admin" | "support";
}

export function loadWebConfig(environment?: RawEnvironment): PublicFrontendConfig {
  loadPublicRealtimeConfig(readRawEnvironment(environment));
  const result = webEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("web", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    appEnv: parsed.APP_ENV,
    nodeEnv: parsed.NODE_ENV,
    appVersion: parsed.APP_VERSION,
    apiUrl: parsed.NEXT_PUBLIC_API_URL,
    port: parsed.PORT ?? parsed.WEB_PORT,
    surface: "web",
  });
}

export function loadAdminConfig(environment?: RawEnvironment): PublicFrontendConfig {
  const result = adminEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("admin", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    appEnv: parsed.APP_ENV,
    nodeEnv: parsed.NODE_ENV,
    appVersion: parsed.APP_VERSION,
    apiUrl: parsed.NEXT_PUBLIC_API_URL,
    port: parsed.PORT ?? parsed.ADMIN_PORT,
    surface: "admin",
  });
}

export function loadSupportConfig(environment?: RawEnvironment): PublicFrontendConfig {
  const result = supportEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("support", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    appEnv: parsed.APP_ENV,
    nodeEnv: parsed.NODE_ENV,
    appVersion: parsed.APP_VERSION,
    apiUrl: parsed.NEXT_PUBLIC_API_URL,
    port: parsed.PORT ?? parsed.SUPPORT_PORT,
    surface: "support",
  });
}
