import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
const b = await chromium.launch({ channel: "chrome" });
try {
  const p = await b.newPage();
  await p.goto("http://127.0.0.1:13001");
  const password = randomBytes(24).toString("hex");
  await writeFile(
    new URL("../../../output/devtools-001/kuma-account.json", import.meta.url),
    JSON.stringify({ username: "prop_venturas_synthetic", password }),
    { mode: 0o600 },
  );
  await p.locator("#floatingInput").fill("prop_venturas_synthetic");
  await p.locator("#floatingPassword").fill(password);
  await p.locator("#repeat").fill(password);
  await p.getByRole("button", { name: "Create", exact: true }).click();
  await p.getByRole("link", { name: "Add New Monitor" }).click();
  console.log((await p.locator("body").innerText()).slice(0, 2400));
  console.log(
    await p
      .locator("input")
      .evaluateAll((xs) => xs.map((x) => ({ type: x.type, id: x.id, placeholder: x.placeholder }))),
  );
  await p.context().storageState({
    path: fileURLToPath(new URL("../../../output/devtools-001/kuma-storage.json", import.meta.url)),
  });
} finally {
  await b.close();
}
