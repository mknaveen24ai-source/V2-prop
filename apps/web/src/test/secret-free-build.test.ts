import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// NP-A12: no NOWPayments credential name or provider configuration reaches a browser bundle.
const root = resolve(import.meta.dirname, "../../../..");
// `NOWPAYMENTS_HOSTED` is the public payment-network enum value, not a configuration key.
const FORBIDDEN =
  /NOWPAYMENTS_(?!HOSTED\b)|PLISIO_(?:API_KEY|BASE_URL|CALLBACK_URL|SUCCESS_URL|FAILURE_URL|[A-Z_]*SECRET)|x-nowpayments-sig/;
const TEXT = /\.(?:[cm]?[jt]sx?|html|css|json|xml|txt|map)$/;

async function files(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { recursive: true, withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && TEXT.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

async function offenders(directory: string, skip: (path: string) => boolean): Promise<string[]> {
  const bad: string[] = [];
  for (const file of await files(directory)) {
    if (skip(file)) continue;
    if (FORBIDDEN.test(await readFile(file, "utf8"))) bad.push(file.slice(root.length + 1));
  }
  return bad;
}

const isTest = (path: string): boolean => /[/\\]test[/\\]|\.test\.[cm]?[jt]sx?$/.test(path);

describe("NP-A12 secret-free browser artifacts", () => {
  it.each(["web", "admin", "support", "marketing"])(
    "apps/%s source (excluding tests) names no provider credential or configuration",
    async (app) => {
      const scanned = await files(resolve(root, "apps", app, "src"));
      expect(scanned.length).toBeGreaterThan(0);
      expect(await offenders(resolve(root, "apps", app, "src"), isTest)).toEqual([]);
    },
  );

  it.each(["web", "admin", "support", "marketing"])(
    "a built apps/%s dist (when present) names no provider credential",
    async (app) => {
      // Built output is scanned whenever it exists locally; CI builds it before this run.
      expect(await offenders(resolve(root, "apps", app, "dist"), () => false)).toEqual([]);
    },
  );

  it("exposes no provider key through a public env prefix", async () => {
    for (const app of ["web", "admin", "support"]) {
      const config = await readFile(resolve(root, "apps", app, "vite.config.ts"), "utf8");
      const prefix = /envPrefix:\s*(\[[^\]]*\]|"[^"]*")/.exec(config)?.[1] ?? "";
      expect(prefix).not.toMatch(/NOWPAYMENTS|PLISIO|""/);
    }
    for (const name of [".env.example", ".env.development.example"]) {
      const text = await readFile(resolve(root, name), "utf8");
      const exported = [...text.matchAll(/^#?\s*((?:VITE|NEXT_PUBLIC)_[A-Z0-9_]+)\s*=/gm)].map(
        (match) => match[1] as string,
      );
      expect(
        exported.filter((key) => /NOWPAYMENTS|PLISIO|IPN|API_KEY|SECRET|PASSWORD/.test(key)),
      ).toEqual([]);
      const providerKeys = [...text.matchAll(/^#?\s*(NOWPAYMENTS_[A-Z0-9_]+)\s*=/gm)].map(
        (match) => match[1] as string,
      );
      expect(providerKeys.length).toBeGreaterThan(0);
      expect(providerKeys.filter((key) => /^(?:VITE|NEXT_PUBLIC)_/.test(key))).toEqual([]);
    }
  });

  it("the marketing build verifier rejects a bundle that names a NOWPayments variable", async () => {
    const verifier = (await import(
      pathToFileURL(resolve(root, "apps/marketing/scripts/verify-output.mjs")).href
    )) as { verifyOutput(directory: string, paths: string[], origin: string): Promise<unknown> };
    const directory = await mkdtemp(join(tmpdir(), "np-a12-"));
    try {
      await mkdir(join(directory, "assets"));
      await writeFile(join(directory, "assets", "app.js"), 'const k="NOWPAYMENTS_API_KEY";');
      await expect(verifier.verifyOutput(directory, ["/"], "https://example.test")).rejects.toThrow(
        /Private reference detected/,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
