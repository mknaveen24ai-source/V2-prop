import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import helmet from "helmet";
import { credentialedCorsOrigin } from "./platform/security/origin-csrf.js";

export const API_PREFIX = "api/v1";

/** S-09: the full API map is served only to local and test environments. */
export function apiDocumentationEnabled(config: Pick<ApiConfig, "appEnv">): boolean {
  return config.appEnv === "local" || config.appEnv === "test";
}

export function configureApiApplication(
  app: INestApplication,
  config: ApiConfig = loadApiConfig(),
): OpenAPIObject {
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  // S-04: API responses are JSON; nothing may render, frame or script them. Caddy repeats the
  // transport headers at the edge. Local/test Swagger UI keeps its own assets working.
  app.use(
    helmet({
      contentSecurityPolicy: apiDocumentationEnabled(config)
        ? false
        : {
            useDefaults: false,
            directives: {
              defaultSrc: ["'none'"],
              frameAncestors: ["'none'"],
              baseUri: ["'none'"],
              formAction: ["'none'"],
            },
          },
      strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true, preload: true },
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
      crossOriginResourcePolicy: { policy: "same-origin" },
    }),
  );
  app.enableCors({
    credentials: true,
    origin(origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) {
      callback(null, credentialedCorsOrigin(origin, config.corsAllowedOrigins));
    },
    allowedHeaders: [
      "content-type",
      "x-csrf-token",
      "idempotency-key",
      "x-request-id",
      "x-correlation-id",
      "x-admin-reauth-proof",
      "authorization",
    ],
  });
  const express = app.getHttpAdapter().getInstance() as {
    set(name: string, value: number | boolean): void;
    disable(name: string): void;
  };
  express.set("trust proxy", config.trustedProxyHops === 0 ? false : config.trustedProxyHops);
  express.disable("x-powered-by");
  const definition = new DocumentBuilder()
    .setTitle("Prop Firm V2 API")
    .setVersion("1.0")
    .addCookieAuth("pf_trader_access", { type: "apiKey", in: "cookie" }, "trader")
    .addCookieAuth("pf_admin_access", { type: "apiKey", in: "cookie" }, "admin")
    .addCookieAuth("pf_support_access", { type: "apiKey", in: "cookie" }, "support")
    .build();
  const openApi = SwaggerModule.createDocument(app, definition);
  if (apiDocumentationEnabled(config)) {
    SwaggerModule.setup(`${API_PREFIX}/docs`, app, openApi);
  }
  return openApi;
}
