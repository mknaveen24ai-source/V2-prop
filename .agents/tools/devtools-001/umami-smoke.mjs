import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const base = "http://127.0.0.1:13002";
const evidence = new URL("../../../output/devtools-001/", import.meta.url);
async function request(path, body, token, method = body ? "POST" : "GET") {
  const r = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      "user-agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  assert(r.ok, `${method} ${path} HTTP ${r.status}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
assert.equal((await fetch(base + "/api/heartbeat")).status, 200);
let password = "umami";
try {
  password = JSON.parse(await readFile(new URL("umami-account.json", evidence), "utf8")).password;
} catch {}
const login = await request("/api/auth/login", { username: "admin", password });
assert(login.token);
const website = await request(
  "/api/websites",
  { name: "Prop Venturas SYNTHETIC ONLY", domain: "devtools.invalid" },
  login.token,
);
assert.match(website.id, /^[0-9a-f-]{36}$/i);
for (const name of [undefined, "synthetic-conversion"])
  await request("/api/send", {
    type: "event",
    payload: {
      website: website.id,
      hostname: "devtools.invalid",
      screen: "1280x720",
      language: "en-US",
      title: "Synthetic tooling fixture",
      url: "/synthetic-only",
      ...(name ? { name } : {}),
    },
  });
const now = Date.now();
const stats = await request(
  `/api/websites/${website.id}/stats?startAt=${now - 60000}&endAt=${now + 60000}`,
  undefined,
  login.token,
);
assert(stats.pageviews >= 1);
const query = `SELECT count(*) FILTER (WHERE event_name = 'synthetic-conversion'), count(*) FILTER (WHERE event_name IS NULL OR event_name = '') FROM website_event WHERE website_id = '${website.id}';`;
const p = spawnSync(
  "docker",
  [
    "compose",
    "-f",
    ".agents/tools/devtools-001/services/compose.yaml",
    "exec",
    "-T",
    "umami-db",
    "psql",
    "-U",
    "umami",
    "-d",
    "umami",
    "-Atc",
    query,
  ],
  { cwd: fileURLToPath(new URL("../../../", import.meta.url)), encoding: "utf8" },
);
assert.equal(p.status, 0);
const [events, pageviews] = p.stdout.trim().split("|").map(Number);
assert(events >= 1);
assert(pageviews >= 1);
if (password === "umami") {
  const next = randomBytes(24).toString("hex");
  assert(login.user.id);
  await request(`/api/users/${login.user.id}`, { password: next }, login.token);
  await writeFile(
    new URL("umami-account.json", evidence),
    JSON.stringify({ username: "admin", password: next }),
    { mode: 0o600 },
  );
}
await writeFile(
  new URL("umami-smoke.json", evidence),
  JSON.stringify(
    {
      result: "PASS",
      websiteId: website.id,
      pageviews,
      conversionEvents: events,
      stats,
      scope: "isolated Umami DB only; no Prop Venturas tracking",
    },
    null,
    2,
  ),
);
console.log("PASS synthetic pageview and conversion persisted; default password rotated");
