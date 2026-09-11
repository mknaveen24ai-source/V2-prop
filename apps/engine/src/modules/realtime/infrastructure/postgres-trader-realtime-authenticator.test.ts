import { randomUUID } from "node:crypto";
import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { SurfaceJwtService, type JwtTrustDomain } from "@propfirm/shared/auth";
import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import { EngineHotState } from "../../runtime/domain/index.js";
import { PostgresTraderRealtimeAuthenticator } from "./postgres-trader-realtime-authenticator.js";

const USER_ID = "20000000-0000-4000-8000-000000000001";
const SESSION_ID = "20000000-0000-4000-8000-000000000002";
const SECRET = Buffer.from("trader-realtime-test-signing-key!!").toString("base64");
const TRUST: JwtTrustDomain = {
  secret: SECRET,
  issuer: "propfirm-test",
  audience: "propfirm-trader-test",
  surface: "TRADER",
  role: "TRADER",
  accessTtlSeconds: 300,
};

class SessionDatabaseStub implements Pick<DatabaseClient, "query"> {
  row: Record<string, unknown> | undefined;
  queryCount = 0;

  query<Row extends QueryResultRow>(
    _text: string,
    _parameters: readonly unknown[],
  ): Promise<{
    command: string;
    rowCount: number;
    oid: number;
    fields: [];
    rows: Row[];
  }> {
    void _text;
    void _parameters;
    this.queryCount += 1;
    const rows: Row[] = this.row === undefined ? [] : [this.row as unknown as Row];
    return Promise.resolve({ command: "SELECT", rowCount: rows.length, oid: 0, fields: [], rows });
  }

  database(): Pick<DatabaseClient, "query"> {
    return this;
  }
}

async function token(domain: JwtTrustDomain = TRUST, issuedAt?: Date): Promise<string> {
  return new SurfaceJwtService(domain).sign({
    subjectId: USER_ID,
    sessionId: SESSION_ID,
    tokenVersion: 3n,
    jwtId: randomUUID(),
    ...(issuedAt === undefined ? {} : { issuedAt }),
  });
}

function harness() {
  const now = new Date();
  let ready = true;
  const first = { ...createHydratedAccountFixture("account-1"), userId: USER_ID };
  const other = {
    ...createHydratedAccountFixture("account-2"),
    userId: "30000000-0000-4000-8000-000000000001",
  };
  const runtime = {
    status: () => ({ ready }),
    hotState: new EngineHotState({ accounts: [first, other], hydratedAt: now }),
  };
  const database = new SessionDatabaseStub();
  database.row = {
    token_version: "3",
    expires_at: new Date(now.getTime() + 60_000),
    revoked_at: null,
    user_status: "ACTIVE",
    user_token_version: "3",
  };
  const authenticator = new PostgresTraderRealtimeAuthenticator(
    database.database(),
    runtime,
    { now: () => now },
    TRUST,
  );
  return { authenticator, database, setReady: (value: boolean) => (ready = value) };
}

describe("PostgresTraderRealtimeAuthenticator", () => {
  it("accepts a valid Trader JWT and derives only durable owned account scope", async () => {
    const test = harness();
    await expect(test.authenticator.authenticate(await token())).resolves.toEqual({
      userId: USER_ID,
      accountIds: ["account-1"],
    });
    expect(test.database.queryCount).toBe(1);
  });

  it("rejects expired, wrong-surface, and wrong-role JWTs", async () => {
    const test = harness();
    const expiredDomain = { ...TRUST, accessTtlSeconds: 1 };
    const invalidTokens = [
      await token(expiredDomain, new Date("2020-01-01T00:00:00.000Z")),
      await token({ ...TRUST, surface: "ADMIN", role: "SUPER_ADMIN" }),
      await token({ ...TRUST, role: "SUPPORT_AGENT" }),
    ];
    for (const invalid of invalidTokens) {
      await expect(test.authenticator.authenticate(invalid)).rejects.toMatchObject({
        code: "TRADER_REALTIME_AUTH_FAILED",
      });
    }
  });

  it("rejects revoked, expired, inactive, or token-version-mismatched sessions", async () => {
    const accessToken = await token();
    for (const row of [
      { revoked_at: new Date() },
      { expires_at: new Date(0) },
      { user_status: "SUSPENDED" },
      { token_version: "4" },
      { user_token_version: "4" },
    ]) {
      const test = harness();
      test.database.row = { ...test.database.row, ...row };
      await expect(test.authenticator.authenticate(accessToken)).rejects.toMatchObject({
        code: "TRADER_REALTIME_AUTH_FAILED",
      });
    }
  });

  it("fails closed while authoritative Engine state is not ready", async () => {
    const test = harness();
    test.setReady(false);
    await expect(test.authenticator.authenticate(await token())).rejects.toMatchObject({
      code: "TRADER_REALTIME_AUTH_FAILED",
    });
  });
});
