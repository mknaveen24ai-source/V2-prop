import { defineConfig } from "vitest/config";

// The harness refuses to load outside local/test. Its own tests default to test, so a plain
// `pnpm test` works; an explicit APP_ENV (e.g. production) is still honoured and refused.
export default defineConfig({
  test: { env: { APP_ENV: process.env["APP_ENV"] ?? "test" } },
});
