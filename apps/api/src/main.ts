// R-02: first import, so the crash handlers exist before configuration or any other module loads.
import "./crash-handlers.js";
import "reflect-metadata";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { configureKycUploadTransport } from "./platform/http/kyc-upload-transport.js";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { AppModule } from "./app.module.js";
import { configureApiApplication } from "./application.js";
import {
  initApiErrorReporting,
  startApiObservability,
} from "./platform/observability/api-observability.js";

export async function bootstrap(): Promise<void> {
  const config = loadApiConfig();
  await initApiErrorReporting(config);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bodyParser: false,
  });
  // O-01: internal-only metrics listener and HTTP instrumentation (before the routes exist).
  await startApiObservability(app, config);
  configureApiApplication(app, config);
  configureKycUploadTransport(app, config);
  await app.listen(config.port);
}

await bootstrap();
