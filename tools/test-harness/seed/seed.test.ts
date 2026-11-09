import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assertSeedTarget, bucket, loadSeedConfig, seedEmail, variantFor } from "./config.js";

const env = {
  APP_ENV: "test",
  DATABASE_URL: "postgresql://u:p@127.0.0.1:55442/pf_sec",
  SEED_API_URL: "http://127.0.0.1:14000/api/v1/",
  SEED_ORIGIN: "http://trader.localhost:18080",
  PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
  SEED_ALLOW_DATABASE: "pf_sec",
  SEED_PASSWORD: randomBytes(12).toString("base64url"),
  SEED_MOCK_CALLBACK_SECRET: randomBytes(32).toString("base64url"),
};

describe("seed target guard", () => {
  it("refuses a database the operator did not name", () => {
    expect(() =>
      assertSeedTarget("postgresql://u:p@localhost:5433/propfirm_v2", undefined),
    ).toThrow(/Refusing to seed database "propfirm_v2"/);
    expect(() => assertSeedTarget("postgresql://u:p@localhost:5433/propfirm_v2", "pf_sec")).toThrow(
      /SEED_ALLOW_DATABASE=propfirm_v2/,
    );
    expect(() =>
      assertSeedTarget("postgresql://u:p@localhost:55442/pf_sec", "pf_sec"),
    ).not.toThrow();
  });

  it("loads defaults matching the Phase 02 volume targets", () => {
    expect(loadSeedConfig([], env)).toMatchObject({
      users: 10_000,
      accounts: 20_000,
      trades: 1_000_000,
      apiUrl: "http://127.0.0.1:14000",
      mockCallbackSecret: env.SEED_MOCK_CALLBACK_SECRET,
    });
  });

  it("settles through the fake NOWPayments provider only when its stack values are supplied", () => {
    expect(loadSeedConfig([], env).nowpayments).toBeUndefined();
    const config = loadSeedConfig([], {
      ...env,
      SEED_NOWPAYMENTS_FAKE_URL: "http://127.0.0.1:14200",
      SEED_NOWPAYMENTS_IPN_SECRET: "ipn-secret-for-seed-test",
      SEED_INTERNAL_SECRET: "internal-secret-for-seed-test",
    });
    expect(config.nowpayments).toEqual({
      fakeUrl: "http://127.0.0.1:14200",
      ipnSecret: "ipn-secret-for-seed-test",
      internalSecret: "internal-secret-for-seed-test",
    });
  });

  it("S-03: requires the run-scoped mock callback secret instead of a public default", () => {
    const { SEED_MOCK_CALLBACK_SECRET: _secret, ...withoutSecret } = env;
    void _secret;
    expect(() => loadSeedConfig([], withoutSecret)).toThrow(/SEED_MOCK_CALLBACK_SECRET/);
  });

  it("rejects plans the per-trader account capacity cannot satisfy", () => {
    expect(() => loadSeedConfig(["--users", "10", "--accounts", "200"], env)).toThrow(
      /At most 10 accounts/,
    );
    expect(() => loadSeedConfig(["--users", "0", "--accounts", "1"], env)).toThrow(
      /at least one user/,
    );
    expect(() => loadSeedConfig(["--users=-1"], env)).toThrow(/whole number/);
  });

  it("requires a target", () => {
    expect(() => loadSeedConfig([], { APP_ENV: "test" })).toThrow(/--stack/);
    expect(() => loadSeedConfig([], { ...env, SEED_PASSWORD: undefined })).toThrow(/SEED_PASSWORD/);
    expect(() => loadSeedConfig([], { ...env, SEED_PASSWORD: "short" })).toThrow(/SEED_PASSWORD/);
  });
});

describe("seed distribution", () => {
  it("assigns stable buckets and roughly the intended lifecycle mix", () => {
    const ids = Array.from(
      { length: 20_000 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    expect(ids.map(bucket)).toEqual(ids.map(bucket));
    const counts = { FUNDED: 0, FAILED: 0, PENDING_REVIEW: 0, ACTIVE: 0 };
    for (const id of ids) counts[variantFor(id)]++;
    expect(counts.FUNDED / ids.length).toBeCloseTo(0.15, 1);
    expect(counts.FAILED / ids.length).toBeCloseTo(0.1, 1);
    expect(counts.PENDING_REVIEW / ids.length).toBeCloseTo(0.05, 1);
    expect(counts.ACTIVE / ids.length).toBeCloseTo(0.7, 1);
  });

  it("formats seed emails that sort and match the cleanup pattern", () => {
    expect(seedEmail(7)).toBe("seed-000007@seed.propventuras.test");
    expect(seedEmail(10_000) > seedEmail(9_999)).toBe(true);
  });
});
