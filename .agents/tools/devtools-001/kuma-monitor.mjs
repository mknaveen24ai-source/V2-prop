import { chromium, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
const evidence = new URL("../../../output/devtools-001/", import.meta.url);
const b = await chromium.launch({ channel: "chrome" });
try {
  const context = await b.newContext({
    storageState: fileURLToPath(new URL("kuma-storage.json", evidence)),
  });
  const p = await context.newPage();
  await p.goto("http://127.0.0.1:13001/dashboard");
  await p.getByRole("link", { name: "Add New Monitor" }).waitFor();
  const saved = p.getByRole("link", { name: "Prop Venturas synthetic health", exact: true });
  if (await saved.count()) {
    await saved.first().click();
  } else {
    await p.getByRole("link", { name: "Add New Monitor" }).click();
    await p.locator("#name").fill("Prop Venturas synthetic health");
    await p.locator("#url").fill("http://synthetic-health:18080");
    await p.getByRole("button", { name: "Save", exact: true }).click();
  }
  await expect(
    p.getByText("Prop Venturas synthetic health", { exact: true }).first(),
  ).toBeVisible();
  await expect(p.getByRole("cell", { name: "200 - OK", exact: true }).first()).toBeVisible({
    timeout: 20000,
  });
  await p.screenshot({ path: fileURLToPath(new URL("kuma-monitor.png", evidence)) });
  await writeFile(
    new URL("kuma-smoke.json", evidence),
    JSON.stringify(
      {
        result: "PASS",
        scope:
          "synthetic HTTP monitor reached Up; private task-owned SQLite; no public status page",
      },
      null,
      2,
    ),
  );
  console.log("PASS synthetic HTTP monitor Up");
} finally {
  await b.close();
}
