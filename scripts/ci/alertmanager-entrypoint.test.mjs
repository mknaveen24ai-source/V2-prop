// D-30: ops/alertmanager/entrypoint.sh renders the Alertmanager config from the environment. Runs
// the script with sh and a stand-in binary (echo), so no container is needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../ops/alertmanager/entrypoint.sh", import.meta.url));
// Built at runtime so no literal resembles a real bot token (secret scanners match that shape).
const TOKEN = `123456789:${"x".repeat(35)}`;
const CHAT = "987654321";

function render(env) {
  const runDir = mkdtempSync(join(tmpdir(), "prop-venturas-alertmanager-"));
  const result = spawnSync("sh", [script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ALERTMANAGER_RUN_DIR: runDir, ALERTMANAGER_BIN: "echo", ...env },
  });
  const read = (name) => {
    try {
      return readFileSync(join(runDir, name), "utf8");
    } catch {
      return null;
    }
  };
  const output = {
    ...result,
    runDir,
    config: read("alertmanager.yml"),
    token: read("telegram-bot-token"),
  };
  return output;
}

test("a bot token and a numeric chat id route every alert to Telegram; the token stays out of the config", (t) => {
  const result = render({
    APP_ENV: "production",
    TELEGRAM_BOT_TOKEN: TOKEN,
    TELEGRAM_CHAT_ID: CHAT,
  });
  t.after(() => rmSync(result.runDir, { recursive: true, force: true }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.config, /receiver: telegram\n/);
  assert.match(result.config, new RegExp(`chat_id: ${CHAT}\\n`));
  assert.match(result.config, /bot_token_file: .*telegram-bot-token\n/);
  assert.match(result.config, /api_url: https:\/\/api\.telegram\.org\n/);
  assert.match(result.config, /send_resolved: true/);
  assert.ok(!result.config.includes(TOKEN), "token must not be written into the config");
  assert.ok(
    !result.stderr.includes(TOKEN) && !result.stdout.includes(TOKEN),
    "token must not be logged",
  );
  assert.equal(result.token, TOKEN);
  assert.equal(statSync(join(result.runDir, "telegram-bot-token")).mode & 0o777, 0o600);
  assert.match(result.stdout, /--config\.file=.*alertmanager\.yml --storage\.path=\/alertmanager/);
});

test("without Telegram settings a non-production stack starts with alerts kept local, and says so", (t) => {
  const result = render({ APP_ENV: "staging" });
  t.after(() => rmSync(result.runDir, { recursive: true, force: true }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.config, /receiver: none\n/);
  assert.match(result.config, /- name: none/);
  assert.doesNotMatch(result.config, /telegram/);
  assert.match(result.stderr, /"level":"warn".*not delivered anywhere/);
});

test("production refuses to start without Telegram settings", (t) => {
  const result = render({ APP_ENV: "production" });
  t.after(() => rmSync(result.runDir, { recursive: true, force: true }));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID/);
  assert.equal(result.config, null);
});

test("a half-set or malformed value always refuses, whatever the environment", (t) => {
  for (const [env, message] of [
    [{ TELEGRAM_BOT_TOKEN: TOKEN }, /TELEGRAM_CHAT_ID/],
    [{ TELEGRAM_CHAT_ID: CHAT }, /TELEGRAM_BOT_TOKEN/],
    [{ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "@Prime24fx" }, /not an @handle/],
    [{ TELEGRAM_BOT_TOKEN: "not-a-token", TELEGRAM_CHAT_ID: CHAT }, /TELEGRAM_BOT_TOKEN/],
    [
      { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: CHAT, TELEGRAM_API_URL: "file:///etc/passwd" },
      /TELEGRAM_API_URL/,
    ],
  ]) {
    const result = render({ APP_ENV: "staging", ...env });
    t.after(() => rmSync(result.runDir, { recursive: true, force: true }));
    assert.equal(result.status, 1, JSON.stringify(env));
    assert.match(result.stderr, message);
    assert.equal(result.config, null);
  }
});
