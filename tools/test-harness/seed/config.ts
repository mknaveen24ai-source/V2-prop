import "../ticks/environment.js";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

export interface SeedConfig {
  readonly databaseUrl: string;
  readonly apiUrl: string;
  readonly origin: string;
  readonly mockCallbackSecret: string;
  /**
   * Fake-NOWPayments settlement: present when the target stack runs the NOWPayments-provider API
   * (`apiUrl` is then that instance). Without it the seed can only sign mock IPNs, and the mock
   * provider has no settlement evidence to retrieve, so nothing is fulfilled.
   */
  readonly nowpayments?:
    | { readonly fakeUrl: string; readonly ipnSecret: string; readonly internalSecret: string }
    | undefined;
  readonly password: string;
  readonly payoutKeyBase64: string;
  readonly users: number;
  readonly accounts: number;
  readonly trades: number;
  readonly coupons: number;
  readonly affiliates: number;
  readonly concurrency: number;
}

export class SeedTargetError extends Error {
  override readonly name = "SeedTargetError";
}

/** The seed only writes to a database the operator names explicitly (never the dev DB by accident). */
export function assertSeedTarget(databaseUrl: string, allowed: string | undefined): void {
  const name = new URL(databaseUrl).pathname.replace(/^\//, "");
  if (!allowed || allowed !== name)
    throw new SeedTargetError(
      `Refusing to seed database "${name}": set SEED_ALLOW_DATABASE=${name} to confirm it is disposable`,
    );
}

const positive = (value: string, label: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new RangeError(`${label} must be a whole number`);
  return parsed;
};

export function loadSeedConfig(argv: readonly string[], env: NodeJS.ProcessEnv): SeedConfig {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      stack: { type: "string" },
      users: { type: "string", default: "10000" },
      accounts: { type: "string", default: "20000" },
      trades: { type: "string", default: "1000000" },
      coupons: { type: "string", default: "200" },
      affiliates: { type: "string", default: "500" },
      concurrency: { type: "string", default: "16" },
    },
  });
  // security-tests/stack.mjs writes everything needed to talk to its disposable stack.
  const stack = values.stack
    ? (JSON.parse(readFileSync(values.stack, "utf8")) as {
        databaseUrl: string;
        urls: { api: string; apiNowpayments?: string; fakeNowpayments?: string };
        origins: { trader: string };
        secrets: {
          payout: string;
          mockCallback: string;
          internal?: string;
          nowpaymentsIpn?: string;
        };
      })
    : undefined;
  const databaseUrl = stack?.databaseUrl ?? env["DATABASE_URL"];
  const fakeUrl = stack?.urls.fakeNowpayments ?? env["SEED_NOWPAYMENTS_FAKE_URL"];
  const ipnSecret = stack?.secrets.nowpaymentsIpn ?? env["SEED_NOWPAYMENTS_IPN_SECRET"];
  const internalSecret = stack?.secrets.internal ?? env["SEED_INTERNAL_SECRET"];
  const nowpayments =
    fakeUrl && ipnSecret && internalSecret ? { fakeUrl, ipnSecret, internalSecret } : undefined;
  const apiUrl =
    (nowpayments && stack?.urls.apiNowpayments) || (stack?.urls.api ?? env["SEED_API_URL"]);
  const origin = stack?.origins.trader ?? env["SEED_ORIGIN"];
  const payoutKeyBase64 = stack?.secrets.payout ?? env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
  // S-03: the API's mock provider no longer uses a public secret; the seed must sign with the
  // run-scoped MOCK_PAYMENT_CALLBACK_SECRET the target API was started with.
  const mockCallbackSecret = stack?.secrets.mockCallback ?? env["SEED_MOCK_CALLBACK_SECRET"];
  if (!databaseUrl || !apiUrl || !origin || !payoutKeyBase64 || !mockCallbackSecret)
    throw new TypeError(
      "Pass --stack security-tests/.state/stack.json, or DATABASE_URL, SEED_API_URL, SEED_ORIGIN, PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64 and SEED_MOCK_CALLBACK_SECRET",
    );
  assertSeedTarget(databaseUrl, env["SEED_ALLOW_DATABASE"]);
  // Supplied by the operator so no login credential lives in the repository.
  const password = env["SEED_PASSWORD"];
  if (!password || password.length < 12)
    throw new TypeError("Set SEED_PASSWORD (at least 12 characters) for the seeded traders");
  const users = positive(values.users, "--users");
  const accounts = positive(values.accounts, "--accounts");
  if (users === 0 && accounts > 0) throw new RangeError("--accounts needs at least one user");
  if (users > 0 && Math.ceil(accounts / users) > 10)
    throw new RangeError("At most 10 accounts per user (per-trader account capacity)");
  return Object.freeze({
    databaseUrl,
    // Phases use full /api/v1 paths, so keep only the service base.
    apiUrl: apiUrl.replace(/\/+$/, "").replace(/\/api\/v1$/, ""),
    origin,
    mockCallbackSecret,
    nowpayments,
    password,
    payoutKeyBase64,
    users,
    accounts,
    trades: positive(values.trades, "--trades"),
    coupons: positive(values.coupons, "--coupons"),
    affiliates: positive(values.affiliates, "--affiliates"),
    concurrency: Math.max(1, positive(values.concurrency, "--concurrency")),
  });
}

/** Deterministic 0-99 bucket for an id, so re-runs pick the same accounts for each variant. */
export function bucket(id: string): number {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0) % 100;
}

export type AccountVariant = "FUNDED" | "FAILED" | "PENDING_REVIEW" | "ACTIVE";
export function variantFor(id: string): AccountVariant {
  const b = bucket(id);
  return b < 15 ? "FUNDED" : b < 25 ? "FAILED" : b < 30 ? "PENDING_REVIEW" : "ACTIVE";
}

export const seedEmail = (n: number): string =>
  `seed-${String(n).padStart(6, "0")}@seed.propventuras.test`;
