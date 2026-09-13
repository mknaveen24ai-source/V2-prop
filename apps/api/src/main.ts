import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { AppModule } from "./app.module.js";
import { configureApiApplication } from "./application.js";

export async function bootstrap(): Promise<void> {
  const config = loadApiConfig();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  configureApiApplication(app, config);
  await app.listen(config.port);
}

await bootstrap();
