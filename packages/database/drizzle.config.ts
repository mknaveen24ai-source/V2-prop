import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/operations/index.ts",
  out: "./src/migrations",
  strict: true,
  verbose: true,
});
