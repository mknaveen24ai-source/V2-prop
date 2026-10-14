import "reflect-metadata";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { configureKycUploadTransport } from "./platform/http/kyc-upload-transport.js";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { AppModule } from "./app.module.js";
import { configureApiApplication } from "./application.js";

export async function bootstrap(): Promise<void> {
  const config = loadApiConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bodyParser: false,
  });
  configureApiApplication(app, config);
  configureKycUploadTransport(app, config);
  await app.listen(config.port);
}

await bootstrap();
