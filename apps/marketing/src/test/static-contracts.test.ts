// Repository files are read only here; no backend package is imported or executed.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { evaluationCatalog } from "../data/evaluation-catalog";
import { publicPages, SITE_ORIGIN } from "../data/site";

const app = process.cwd();
const root = resolve(app, "../..");

describe("static public contracts", () => {
  it("shows the five approved weekly prices", () => {
    expect(evaluationCatalog.tiers.map((t) => t.weeklyFee)).toEqual([
      "9.00000000",
      "19.00000000",
      "29.00000000",
      "49.00000000",
      "99.00000000",
    ]);
  });
  it("matches the documented six-size current one-step contract and new-sale migration", () => {
    const doc = readFileSync(resolve(root, "docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md"), "utf8");
    const oldMigration = readFileSync(
      resolve(root, "packages/database/src/migrations/0031_one_step_business_model.sql"),
      "utf8",
    );
    const currentMigration = readFileSync(
      resolve(root, "packages/database/src/migrations/0034_development_business_rules.sql"),
      "utf8",
    );
    const sizes = [...doc.matchAll(/^\| (\$[\d,]+) \| \$\d+ \|$/gm)].map((match) => match[1]);
    expect(evaluationCatalog.tiers.map((tier) => tier.displaySize)).toEqual(
      sizes.filter((size) => size !== "$5,000"),
    );
    for (const tier of evaluationCatalog.tiers)
      expect(oldMigration).toContain(`${tier.accountSize}.00000000`);
    expect(doc).toContain("12% profit target, 2% daily DD");
    expect(doc).toContain("4% TRAILING maximum DD with NO LOCK");
    expect(doc).toContain("35% consistency completion gate for all development One-Step accounts");
    expect(currentMigration).toContain("SET consistency_percent=35.00000000");
    expect(evaluationCatalog.rules.map((rule) => rule.value)).toEqual([
      "12%",
      "2%",
      "4% trailing",
      "35%",
      "Unlimited",
    ]);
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
    expect(files.filter((file) => file.endsWith(".webp"))).toHaveLength(20);
    expect(files).toHaveLength(21);
    expect(files).toContain("og-pipzora.png");
    expect(readFileSync(resolve(app, "public/favicon.svg"), "utf8")).toBe(
      readFileSync(resolve(root, "apps/web/public/favicon.svg"), "utf8"),
    );
  });

  it("ships valid brand exports and references both favicon formats and the touch icon", () => {
    for (const [file, width, height] of [
      ["images/og-pipzora.png", 1200, 630],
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
    // O-01: the shared browser-safe PII scrubber and the Sentry browser SDK are the only additions.
    expect(Object.keys(manifest.dependencies).sort()).toEqual([
      "@propfirm/shared",
      "@propfirm/ui",
      "@sentry/browser",
      "lucide-react",
      "react",
      "react-dom",
      "react-router-dom",
    ]);
    const config = readFileSync(resolve(app, "vite.config.ts"), "utf8");
    expect(config).toContain("envDir: false");
    expect(config).not.toContain("loadEnv");
    // O-01: the only environment exposed to the public bundle is the public Sentry DSN settings.
    expect(config).toContain('envPrefix: ["MARKETING_UNUSED_", "NEXT_PUBLIC_SENTRY_"]');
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
      // O-01: error-tracking.ts alone reads build-time settings, and only NEXT_PUBLIC_SENTRY_*.
      const errorTracking = file.name === "error-tracking.ts";
      expect(source).not.toMatch(
        errorTracking
          ? /@propfirm\/(?:api|engine|worker|database|providers|config)|api-client|process\.env|\/api\/v1|\/realtime|(?:wss?|postgres(?:ql)?|redis):\/\//
          : /@propfirm\/(?:api|engine|worker|database|providers|config)|api-client|process\.env|import\.meta\.env|\/api\/v1|\/realtime|(?:wss?|postgres(?:ql)?|redis):\/\//,
      );
      if (errorTracking) {
        const settings = [...source.matchAll(/setting\("([A-Za-z_]+)"\)/g)].map((m) => m[1]);
        expect(settings.length).toBeGreaterThan(0);
        expect(settings.every((name) => name?.startsWith("NEXT_PUBLIC_SENTRY_"))).toBe(true);
        expect(source.match(/import\.meta\.env/g)).toHaveLength(1);
      }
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
