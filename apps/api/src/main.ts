import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { AppModule } from "./app.module.js";

export async function bootstrap(): Promise<void> {
  const config = loadApiConfig();
  const app = await NestFactory.create(AppModule);
  await app.listen(config.port);
}

await bootstrap();
