// One command: bring the disposable stack up, run the suite, always tear down.
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const cwd = dirname(fileURLToPath(import.meta.url));
const step = (args) => spawnSync(args[0], args.slice(1), { cwd, stdio: "inherit" }).status ?? 1;
let status = step(["node", "stack.mjs", "up"]);
if (status === 0) status = step(["pnpm", "exec", "vitest", "run", ...process.argv.slice(2)]);
if (!process.env.SEC_KEEP_STACK) step(["node", "stack.mjs", "down"]);
process.exitCode = status;
