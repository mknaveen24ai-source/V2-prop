import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { identity, root } from "./tests.mjs";

const [mode, target] = process.argv.slice(2);
const directory = resolve(target);
const archive = resolve(directory, "builds.tar");
const metadata = resolve(directory, "builds.json");
const requiredPaths = [
  "packages/config/dist",
  "packages/database/dist",
  "apps/api/dist",
  "apps/engine/dist",
  "apps/worker/dist",
];
const checkPrerequisites = (paths) => {
  for (const path of requiredPaths) assert.ok(paths.includes(path), `Missing prerequisite ${path}`);
};
function tar(args) {
  const result = spawnSync("tar", args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
const digest = () => createHash("sha256").update(readFileSync(archive)).digest("hex");
if (mode === "pack") {
  mkdirSync(directory, { recursive: true });
  const paths = ["apps", "packages"]
    .flatMap((parent) =>
      readdirSync(resolve(root, parent))
        .map((name) => `${parent}/${name}/dist`)
        .filter((path) => existsSync(resolve(root, path))),
    )
    .sort();
  // Only build tasks run before packaging on a fresh runner. Reuse their Turbo
  // content-addressed cache so lint/typecheck do not rebuild the same dependencies.
  assert.ok(existsSync(resolve(root, ".turbo/cache")));
  paths.push(".turbo/cache");
  checkPrerequisites(paths);
  tar(["-cf", archive, ...paths]);
  writeFileSync(
    metadata,
    `${JSON.stringify({ ...identity(), paths, sha256: digest() }, null, 2)}\n`,
  );
} else if (mode === "restore") {
  const data = JSON.parse(readFileSync(metadata, "utf8"));
  for (const [key, value] of Object.entries(identity()))
    assert.equal(data[key], value, `Build artifact ${key}`);
  assert.equal(data.sha256, digest(), "Build artifact checksum");
  for (const path of data.paths) {
    assert.ok(path === ".turbo/cache" || /^(apps|packages)\/[a-z-]+\/dist$/.test(path));
  }
  for (const entry of tar(["-tf", archive]).trim().split("\n")) {
    assert.ok(!entry.split("/").includes(".."));
    assert.ok(
      data.paths.some((path) => entry === path || entry.startsWith(`${path}/`)),
      `Unsafe archive entry: ${entry}`,
    );
  }
  assert.ok(
    !tar(["-tvf", archive])
      .split("\n")
      .some((entry) => /^[lh]/.test(entry)),
    "Archive links are forbidden",
  );
  tar(["-xf", archive]);
  for (const path of data.paths) assert.ok(existsSync(resolve(root, path)));
  checkPrerequisites(data.paths);
} else throw new Error(`Unknown mode: ${mode}`);
