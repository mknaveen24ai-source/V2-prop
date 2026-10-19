import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: [
    ["list"],
    ["json", { outputFile: "../../../output/devtools-001/playwright-results.json" }],
  ],
  outputDir: "../../../output/devtools-001/browser-artifacts",
  use: {
    browserName: "chromium",
    channel: "chrome",
    headless: true,
    trace: "on",
    screenshot: "on",
    baseURL: "http://127.0.0.1:16006",
  },
});
