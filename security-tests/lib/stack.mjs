import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Client, rawRequest } from "./http.mjs";

const statePath = resolve(dirname(fileURLToPath(import.meta.url)), "../.state/stack.json");
export const state = JSON.parse(readFileSync(statePath, "utf8"));

export const PASSWORD = "Security-Suite-Password-1!";
export const pool = new pg.Pool({ connectionString: state.databaseUrl, max: 4 });
export const sql = async (text, params = []) => (await pool.query(text, params)).rows;

const hostOf = (origin) => new URL(origin).host;

/** Browser-like client that goes through Caddy with the given public host. */
export function surfaceClient(surface = "trader") {
  const origin = state.origins[surface];
  const base = state.urls[`caddy${surface[0].toUpperCase()}${surface.slice(1)}`];
  return new Client({ base, origin, host: hostOf(origin) });
}

export function apiClient(base = state.urls.api, origin = state.origins.trader) {
  return new Client({ base, origin });
}

export async function registerTrader({ verified = true, country = "IN" } = {}) {
  const email = `sec-${randomUUID()}@example.test`;
  const client = surfaceClient("trader");
  const registered = await client.post("/api/v1/auth/register", {
    firstName: "Sec",
    lastName: "Tester",
    email,
    country,
    password: PASSWORD,
    passwordConfirmation: PASSWORD,
    acceptTerms: true,
    acceptPrivacy: true,
    acceptRiskDisclosure: true,
    acceptMarketing: false,
  });
  if (registered.status >= 300) throw new Error(`register ${registered.status} ${registered.text}`);
  // Stand-in for clicking the emailed link: no email is sent in this suite.
  if (verified)
    await sql("UPDATE users SET email_verified_at=now() WHERE email_normalized=$1", [email]);
  const [user] = await sql("SELECT id FROM users WHERE email_normalized=$1", [email]);
  return { email, client, userId: user.id };
}

export async function loginTrader() {
  const trader = await registerTrader();
  const response = await trader.client.post("/api/v1/auth/login", {
    email: trader.email,
    password: PASSWORD,
  });
  if (response.status !== 200 && response.status !== 201)
    throw new Error(`login ${response.status} ${response.text}`);
  return trader;
}

export const ids = (response) => JSON.stringify(response.json ?? response.text);
export { rawRequest };
