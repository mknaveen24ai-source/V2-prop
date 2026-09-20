import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

const supportPort = Number(process.env["SUPPORT_PORT"] ?? "3002");

export default defineConfig({
  envDir: "../..",
  envPrefix: ["VITE_", "NEXT_PUBLIC_"],
  plugins: [react(), tailwindcss()],
  server: { port: supportPort, strictPort: true },
  preview: { port: supportPort, strictPort: true },
  test: { environment: "jsdom", setupFiles: ["./src/test/setup.ts"] },
});
