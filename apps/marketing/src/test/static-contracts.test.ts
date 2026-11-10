// Repository files are read only here; no backend package is imported or executed.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { evaluationCatalog } from "../data/evaluation-catalog";
import { publicPages, SITE_ORIGIN, TRADER_APP_ORIGIN, TRADER_REGISTER_URL } from "../data/site";

const app = process.cwd();
const root = resolve(app, "../..");

describe("static public contracts", () => {
  it("shows the ten approved weekly prices for both plans", () => {
    const authority = readFileSync(
      resolve(root, "packages/shared/src/challenge-products/rolling-prices.ts"),
      "utf8",
    );
    const expected = {
      ONE_STEP: ["14.99000000", "29.99000000", "49.99000000", "69.99000000", "119.99000000"],
      TWO_STEP: ["11.99000000", "23.99000000", "39.99000000", "55.99000000", "95.99000000"],
    } as const;
    const sizes = ["10000", "25000", "50000", "100000", "200000"];
    for (const plan of ["ONE_STEP", "TWO_STEP"] as const) {
      expect(evaluationCatalog.tiers[plan].map((tier) => tier.weeklyFee)).toEqual(expected[plan]);
      expect(evaluationCatalog.tiers[plan].map((tier) => tier.accountSize)).toEqual(sizes);
      expect(evaluationCatalog.tiers[plan].map((tier) => tier.displaySize)).toEqual([
        "$10,000",
        "$25,000",
        "$50,000",
        "$100,000",
        "$200,000",
      ]);
      sizes.forEach((size, index) => {
        expect(authority).toContain(`"${size}.00000000": "${expected[plan][index]}"`);
      });
    }
    const serialized = JSON.stringify(evaluationCatalog.tiers);
    for (const retired of ["9.00000000", "19.00000000", "29.00000000", "99.00000000"])
      expect(serialized).not.toContain(`"${retired}"`);
  });

  it("publishes the approved rolling rule values and rule version", () => {
    expect(evaluationCatalog.ruleVersion).toBe(4);
    expect(evaluationCatalog.plans.map((plan) => [plan.name, plan.target])).toEqual([
      ["One-Step", "12%"],
      ["Two-Step", "6% + 6%"],
    ]);
    expect(evaluationCatalog.rules.map((rule) => [rule.label, rule.value])).toEqual([
      ["Profit target", "12% or 6% + 6%"],
      ["Daily drawdown", "2%"],
      ["Maximum drawdown", "4% trailing"],
      ["Consistency", "35%"],
      ["Subscription", "168-hour weeks"],
      ["Inactivity", "240 hours"],
      ["Duration", "Continuous while subscribed and active"],
    ]);
    const descriptions = evaluationCatalog.rules.map((rule) => rule.description).join(" ");
    expect(descriptions).toContain("verified end-of-day equity at 00:00 UTC");
    expect(descriptions).toContain("No trailing lock");
    expect(descriptions).toContain("Inclusive");
    expect(descriptions).toContain("1 to 4 per purchase, any day");
    expect(descriptions).toContain("240 hours without a qualifying order or trade");
    expect(evaluationCatalog.availability).toBe("Pre-launch — not publicly available");
  });

  it("sends every purchase call to action to the trader app sign-up route", () => {
    expect(TRADER_APP_ORIGIN).toBe("https://app.propventuras.com");
    expect(TRADER_REGISTER_URL).toBe(`${TRADER_APP_ORIGIN}/register`);
    expect(new URL(TRADER_REGISTER_URL).search).toBe("");
  });

  it("includes exactly the public routes in the sitemap and correct robots origin", () => {
    const sitemap = readFileSync(resolve(app, "public/sitemap.xml"), "utf8");
    expect([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual(
      publicPages.map((page) => `${SITE_ORIGIN}${page.path}`),
    );
    expect(readFileSync(resolve(app, "public/robots.txt"), "utf8")).toContain(
      `Sitemap: ${SITE_ORIGIN}/sitemap.xml`,
    );
    expect(readdirSync(resolve(app, "public"))).not.toContain("_redirects");
  });

  it("contains local responsive photography and the existing brand favicon", () => {
    const files = readdirSync(resolve(app, "public/images"));
    for (const name of ["hero", "alpine", "stairs", "district", "water"])
      for (const width of [640, 960, 1280, 1600]) expect(files).toContain(`${name}-${width}.webp`);
    for (const width of [640, 960, 1280, 1600])
      expect(files).toContain(`hero-towers-${width}.webp`);
    for (const width of [480, 960]) expect(files).toContain(`hero-king-${width}.webp`);
    expect(files.filter((file) => file.endsWith(".webp"))).toHaveLength(26);
    expect(files).toHaveLength(27);
    expect(files).toContain("og-prop-venturas.png");
    expect(readFileSync(resolve(app, "public/favicon.svg"), "utf8")).toBe(
      readFileSync(resolve(root, "apps/web/public/favicon.svg"), "utf8"),
    );
  });

  it("ships valid brand exports and references both favicon formats and the touch icon", () => {
    for (const [file, width, height] of [
      ["images/og-prop-venturas.png", 1200, 630],
      ["apple-touch-icon.png", 180, 180],
    ] as const) {
      const png = readFileSync(resolve(app, "public", file));
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(png.readUInt32BE(16)).toBe(width);
      expect(png.readUInt32BE(20)).toBe(height);
    }
    const ico = readFileSync(resolve(app, "public/favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(3);
    expect([0, 1, 2].map((index) => [ico[6 + index * 16], ico[7 + index * 16]]).sort()).toEqual([
      [16, 16],
      [32, 32],
      [48, 48],
    ]);
    const template = readFileSync(resolve(app, "index.html"), "utf8");
    expect(template).toContain('href="/favicon.ico" sizes="16x16 32x32 48x48"');
    expect(template).toContain('href="/favicon.svg" type="image/svg+xml"');
    expect(template).toContain(
      'rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180"',
    );
  });

  it("depends only on public UI and the lightweight frontend stack", () => {
    const manifest = JSON.parse(readFileSync(resolve(app, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies).sort()).toEqual([
      "@propfirm/ui",
      "lucide-react",
      "react",
      "react-dom",
      "react-router-dom",
    ]);
    const config = readFileSync(resolve(app, "vite.config.ts"), "utf8");
    expect(config).toContain("envDir: false");
    expect(config).not.toContain("loadEnv");
  });

  it("carries no error tracking: no Sentry dependency, source or environment prefix (D-32)", () => {
    const manifestText = readFileSync(resolve(app, "package.json"), "utf8");
    expect(manifestText.toLowerCase()).not.toContain("sentry");
    expect(manifestText).not.toContain("@propfirm/shared");
    const config = readFileSync(resolve(app, "vite.config.ts"), "utf8");
    expect(config).toContain('envPrefix: "MARKETING_UNUSED_"');
    expect(config.toLowerCase()).not.toContain("sentry");
    const files = readdirSync(resolve(app, "src"), { recursive: true, withFileTypes: true });
    for (const file of files.filter((f) => f.isFile() && /\.(ts|tsx)$/.test(f.name))) {
      if (file.name === "static-contracts.test.ts") continue;
      const source = readFileSync(resolve(file.parentPath, file.name), "utf8");
      expect(source.toLowerCase(), file.name).not.toContain("sentry");
    }
  });

  it("uses only local assets and no network, operational or secret references in client source", () => {
    const sourceFiles = readdirSync(resolve(app, "src"), {
      recursive: true,
      withFileTypes: true,
    }).filter(
      (file) =>
        file.isFile() && !file.parentPath.includes("/test") && /\.(ts|tsx|css)$/.test(file.name),
    );
    for (const file of sourceFiles) {
      const source = readFileSync(resolve(file.parentPath, file.name), "utf8");
      expect(source).not.toMatch(/\b(?:fetch|WebSocket|XMLHttpRequest|EventSource)\s*\(/);
      expect(source).not.toMatch(
        /@propfirm\/(?:api|engine|worker|database|providers|config)|api-client|process\.env|import\.meta\.env|\/api\/v1|\/realtime|(?:wss?|postgres(?:ql)?|redis):\/\//,
      );
      expect(source).not.toMatch(/DATABASE_URL|REDIS_URL|API_KEY|AUTH_SECRET|sk-ant-api/);
    }
  });

  it("provides a reduced-motion style and keyboard skip link", () => {
    const styles = readFileSync(resolve(app, "src/styles/marketing.css"), "utf8");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(styles).toContain("animation: none !important");
    expect(readFileSync(resolve(app, "src/app.tsx"), "utf8")).toContain("Skip to content");
  });
});
