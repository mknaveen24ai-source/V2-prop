import { chromium } from "@playwright/test";
const b = await chromium.launch({ channel: "chrome" });
const p = await b.newPage();
await p.goto("http://127.0.0.1:13001");
await p.waitForTimeout(1000);
console.log((await p.locator("body").innerText()).slice(0, 3000));
console.log(
  await p
    .locator("input")
    .evaluateAll((xs) => xs.map((x) => ({ type: x.type, id: x.id, placeholder: x.placeholder }))),
);
await b.close();
