import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// ARCH-1: layering inside apps/api/src/modules/<module>/{domain,application,infrastructure,presentation}.
// Two kinds of violation are checked, on non-test source files, by import specifier:
//   innerLayer   a file in domain/ or application/ imports @propfirm/database, or its own
//                module's infrastructure folder
//   crossModule  a file imports another module's infrastructure folder instead of that module's
//                public entry
// Test files (*.test.ts) are not scanned, and the ESLint rule skips them too.
export const KINDS = ["innerLayer", "crossModule"] as const;
export type Kind = (typeof KINDS)[number];

export interface Violation {
  readonly file: string;
  readonly import: string;
}
export type KindedViolation = Violation & { readonly kind: Kind };

export const MODULES_DIR = "apps/api/src/modules";
const INNER_LAYERS = ["domain", "application"];
const IMPORT_PATTERN =
  /(?:\bimport|\bexport)\s[^;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

export function moduleSources(root: string, directory: string = MODULES_DIR): string[] {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) return moduleSources(root, relative);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [relative] : [];
  });
}

export function specifiers(source: string): string[] {
  return [...source.matchAll(IMPORT_PATTERN)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

export function violationsOf(file: string, source: string): KindedViolation[] {
  const [moduleName, layerName] = file.slice(MODULES_DIR.length + 1).split("/");
  if (moduleName === undefined) return [];
  const inner = layerName !== undefined && INNER_LAYERS.includes(layerName);
  const found: KindedViolation[] = [];
  for (const specifier of specifiers(source)) {
    if (inner && /^@propfirm\/database(\/|$)/.test(specifier)) {
      found.push({ kind: "innerLayer", file, import: specifier });
    }
    if (!specifier.startsWith(".")) continue;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
    if (!target.startsWith(`${MODULES_DIR}/`)) continue;
    const [targetModule, targetLayer] = target.slice(MODULES_DIR.length + 1).split("/");
    if (targetLayer !== "infrastructure") continue;
    if (targetModule !== moduleName) found.push({ kind: "crossModule", file, import: specifier });
    else if (inner) found.push({ kind: "innerLayer", file, import: specifier });
  }
  return found;
}

export function scanViolations(root: string): KindedViolation[] {
  const unique = new Map<string, KindedViolation>();
  for (const file of moduleSources(root)) {
    for (const v of violationsOf(file, readFileSync(path.join(root, file), "utf8"))) {
      unique.set(`${v.kind} | ${key(v)}`, v); // one entry per file and specifier, however many statements
    }
  }
  return [...unique.values()];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareViolations(a: Violation, b: Violation): number {
  return compareText(a.file, b.file) || compareText(a.import, b.import);
}

export function sortViolations(list: readonly Violation[]): Violation[] {
  return [...list].sort(compareViolations);
}

export function key(v: Violation): string {
  return `${v.file} | ${v.import}`;
}
