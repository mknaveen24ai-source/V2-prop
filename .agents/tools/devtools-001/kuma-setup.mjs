import { chromium, expect } from "@playwright/test";
const b = await chromium.launch({ channel: "chrome" });
try {
  const p = await b.newPage();
  await p.goto("http://127.0.0.1:13001");
  await p.getByText("SQLite", { exact: true }).click();
  await p.getByRole("button", { name: "Next", exact: true }).click();
  await p.waitForTimeout(2500);
  console.log((await p.locator("body").innerText()).slice(0, 2000));
  console.log(
    await p
      .locator("input")
      .evaluateAll((xs) => xs.map((x) => ({ type: x.type, id: x.id, placeholder: x.placeholder }))),
  );
} finally {
  await b.close();
}
