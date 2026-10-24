import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";

function publicBundleBoundary(): Plugin {
  return {
    name: "marketing-public-bundle-boundary",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of chunk.moduleIds) {
          if (
            /(?:\/apps\/(?:api|engine|worker|admin|support|web)\/|\/packages\/(?:database|providers|config|contracts|shared)\/|\/(?:lightweight-charts|recharts|@anthropic-ai)\/)/.test(
              id,
            ) &&
            // O-01: the one shared, browser-safe PII scrubber is the only workspace module
            // outside @propfirm/ui that the public site may bundle.
            !/\/packages\/shared\/dist\/observability\/[a-z-]+\.js$/.test(id)
          ) {
            this.error("Marketing build contains a module outside the public frontend boundary");
          }
        }
      }
    },
  };
}

export default defineConfig({
  // Do not read the monorepo's operational .env or expose any other environment prefix.
  envDir: false,
  // Only the public Sentry DSN settings are exposed (O-01); nothing else from the environment.
  envPrefix: ["MARKETING_UNUSED_", "NEXT_PUBLIC_SENTRY_"],
  plugins: [react(), tailwindcss(), publicBundleBoundary()],
  ssr: { noExternal: ["@propfirm/ui"] },
  server: { port: 4174, strictPort: true },
  build: { sourcemap: false },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/test/**/*.test.ts", "src/test/**/*.test.tsx"],
  },
});
