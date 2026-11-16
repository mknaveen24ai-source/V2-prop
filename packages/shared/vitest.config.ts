import { defineConfig } from "vitest/config";

// Coverage applies only to `pnpm test:coverage`; plain `vitest run` ignores it.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/**/*.integration.test.ts", "src/**/*.d.ts"],
      thresholds: { lines: 83, branches: 71, functions: 89, statements: 81 },
    },
  },
});
