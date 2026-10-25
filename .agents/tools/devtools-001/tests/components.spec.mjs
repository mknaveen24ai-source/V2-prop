import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test("existing Radix dialog supports keyboard open, escape, and focus return", async ({
  page,
}, info) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const response = await page.goto(
    "/iframe.html?id=prop-venturas-existing--existing-dialog&viewMode=story",
  );
  expect(response.status()).toBe(200);
  const trigger = page.getByRole("button", { name: "Open synthetic dialog" });
  await expect(trigger).toBeVisible();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCSS("position", "fixed");
  await expect(page.getByRole("heading", { name: "Synthetic tooling fixture" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("dialog.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(trigger).toBeFocused();
  expect(errors).toEqual([]);
});
test("synthetic Query loading, error and refresh", async ({ page }) => {
  await page.goto("/iframe.html?id=prop-venturas-synthetic--read-summary&viewMode=story");
  await expect(page.getByRole("status")).toHaveText("Loading");
  await expect(page.getByRole("status")).toHaveText("Synthetic read-only summary");
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByRole("status")).toHaveText("Synthetic read-only summary");
  await page.getByRole("button", { name: "Toggle failure" }).click();
  await expect(page.getByRole("status")).toHaveText("Error: synthetic unavailable");
});
test("synthetic Admin table preserves stable row identity", async ({ page }) => {
  await page.goto("/iframe.html?id=prop-venturas-synthetic--admin-table&viewMode=story");
  const table = page.getByRole("table", { name: "Synthetic Admin table" });
  await expect(table.getByRole("row")).toHaveCount(6);
  await expect(table.getByText("synthetic-4", { exact: true })).toBeVisible();
});
test("virtual fixture bounds DOM and reaches the final synthetic row", async ({ page }) => {
  await page.goto("/iframe.html?id=prop-venturas-synthetic--virtual-history&viewMode=story");
  await expect(page.getByText("Synthetic trade 0", { exact: true })).toBeVisible();
  expect(await page.getByRole("listitem").count()).toBeLessThan(40);
  const region = page.getByRole("region", { name: "Scrollable synthetic history" });
  await region.focus();
  await region.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await expect(page.getByText("Synthetic trade 9999", { exact: true })).toBeVisible();
  expect(await page.getByRole("listitem").count()).toBeLessThan(40);
});

test("existing styled dialog meets automated WCAG contrast", async ({ page }, info) => {
  await page.goto("/iframe.html?id=prop-venturas-existing--existing-dialog&viewMode=story");
  await page.getByRole("button", { name: "Open synthetic dialog" }).click();
  await expect(page.getByRole("dialog")).toHaveCSS("position", "fixed");
  const axe = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  await info.attach("axe.json", { body: JSON.stringify(axe), contentType: "application/json" });
  expect(axe.violations).toEqual([]);
});
