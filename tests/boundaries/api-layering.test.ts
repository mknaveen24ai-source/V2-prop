import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, test } from "vitest";
import {
  KINDS,
  key,
  moduleSources,
  scanViolations,
  sortViolations,
  violationsOf,
  type Kind,
  type Violation,
} from "./api-layering-scan.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../");
const allowList = JSON.parse(
  readFileSync(path.join(repositoryRoot, "tests/boundaries/api-layering-allowlist.json"), "utf8"),
) as Record<Kind, Violation[]>;

// ARCH-1: the allow-list is today's violations and may only shrink. Fix a violation, delete its
// entry, and lower the pinned count in the same commit. The count is exact, so a new violation cannot
// take the place of a fixed one without a visible change to the pin.
const PINNED_COUNT: Readonly<Record<Kind, number>> = { innerLayer: 18, crossModule: 34 };

describe("API module layering", () => {
  const found = scanViolations(repositoryRoot);

  test.each(KINDS)("%s: no violation outside the allow-list", (kind) => {
    const allowed = new Set(allowList[kind].map(key));
    const actual = found.filter((v) => v.kind === kind).map(key);
    expect(actual.filter((entry) => !allowed.has(entry))).toEqual([]);
  });

  test.each(KINDS)("%s: no stale allow-list entry", (kind) => {
    const actual = new Set(found.filter((v) => v.kind === kind).map(key));
    expect(allowList[kind].map(key).filter((entry) => !actual.has(entry))).toEqual([]);
  });

  test.each(KINDS)("%s: allow-list is sorted, unique and equals its pinned count", (kind) => {
    const keys = allowList[kind].map(key);
    expect(keys).toEqual(sortViolations(allowList[kind]).map(key));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBe(PINNED_COUNT[kind]);
  });

  test("the scanner reports each kind on a planted import", () => {
    const planted = (file: string, specifier: string): string[] =>
      violationsOf(`apps/api/src/modules/${file}`, `import { x } from "${specifier}";`).map(
        (v) => v.kind,
      );
    expect(planted("payouts/domain/a.ts", "../infrastructure/b.js")).toEqual(["innerLayer"]);
    expect(planted("payouts/application/a.ts", "../infrastructure/b.js")).toEqual(["innerLayer"]);
    expect(planted("payouts/domain/a.ts", "@propfirm/database")).toEqual(["innerLayer"]);
    expect(planted("billing/a.ts", "../challenges/infrastructure/b.js")).toEqual(["crossModule"]);
    expect(planted("payouts/application/a.ts", "../../challenges/infrastructure/b.js")).toEqual([
      "crossModule",
    ]);
    expect(planted("payouts/presentation/a.ts", "../infrastructure/b.js")).toEqual([]);
    expect(planted("payouts/infrastructure/a.ts", "@propfirm/database")).toEqual([]);
    expect(planted("payouts/application/a.ts", "../domain/b.js")).toEqual([]);
    // Forms the ESLint rule does not see: the scan is the gate for these.
    const other = (code: string): string[] =>
      violationsOf("apps/api/src/modules/payouts/domain/a.ts", code).map((v) => v.kind);
    expect(other('export * from "../infrastructure/b.js";')).toEqual(["innerLayer"]);
    expect(other('const m = await import("../infrastructure/b.js");')).toEqual(["innerLayer"]);
  });

  test("ESLint rejects the same planted violations in a file that is not allow-listed", async () => {
    const listed = new Set([...allowList.innerLayer, ...allowList.crossModule].map((v) => v.file));
    const clean = (layer: string): string => {
      const file = moduleSources(repositoryRoot).find(
        (candidate) =>
          candidate.includes(`/${layer}/`) &&
          candidate.split("/").length === 7 && // directly inside the layer folder
          !listed.has(candidate),
      );
      if (file === undefined) throw new Error(`no ${layer} file to plant in`);
      return path.join(repositoryRoot, file);
    };
    const eslint = new ESLint({ cwd: repositoryRoot });
    const plant = async (filePath: string, code: string): Promise<boolean> => {
      const [result] = await eslint.lintText(code, { filePath });
      return result?.messages.some((m) => m.ruleId === "no-restricted-imports") ?? false;
    };
    const domain = clean("domain");
    expect(await plant(domain, 'import "../infrastructure/planted.js";')).toBe(true);
    expect(await plant(domain, 'import "@propfirm/database";')).toBe(true);
    expect(await plant(domain, 'import "../../billing/infrastructure/planted.js";')).toBe(true);
    expect(await plant(domain, 'import "../domain/planted.js";')).toBe(false);
  }, 60_000);
});
