import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

const adminPort = Number(process.env["ADMIN_PORT"] ?? "3001");

export default defineConfig({
  envDir: "../..",
  envPrefix: ["VITE_", "NEXT_PUBLIC_"],
  plugins: [react(), tailwindcss()],
  server: { port: adminPort, strictPort: true },
  preview: { port: adminPort, strictPort: true },
  test: { environment: "jsdom", setupFiles: ["./src/test/setup.ts"] },
});
