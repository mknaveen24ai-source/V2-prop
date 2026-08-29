import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";

export async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const port = process.env["PORT"] ? parseInt(process.env["PORT"], 10) : 4000;
  await app.listen(port);
}

if (process.env["NODE_ENV"] !== "test") {
  void bootstrap();
}
