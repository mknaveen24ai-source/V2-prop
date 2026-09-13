import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

const webPort = Number(process.env["WEB_PORT"] ?? "3000");

export default defineConfig({
  envDir: "../..",
  envPrefix: ["VITE_", "NEXT_PUBLIC_"],
  plugins: [react(), tailwindcss()],
  server: {
    port: webPort,
    strictPort: true,
  },
  preview: {
    port: webPort,
    strictPort: true,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
  },
});
