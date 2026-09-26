import { spawn } from "node:child_process";

const tsc = spawn("tsc", ["-p", "tsconfig.json", "--watch", "--preserveWatchOutput"], {
  stdio: "inherit",
  shell: true,
});

const node = spawn("node", ["--watch", "dist/main.js"], {
  stdio: "inherit",
  shell: true,
});

function shutdown() {
  try {
    tsc.kill("SIGTERM");
  } catch {}
  try {
    node.kill("SIGTERM");
  } catch {}
  process.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

tsc.on("close", (code) => {
  if (code !== 0 && code !== null) {
    shutdown();
  }
});

node.on("close", (code) => {
  if (code !== 0 && code !== null) {
    shutdown();
  }
});
