import type * as Database from "@propfirm/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { AdminAuthService } from "./admin-auth.service.js";

const { query } = vi.hoisted(() => ({
  query: vi.fn<(sql: string, args?: readonly unknown[]) => Promise<unknown>>(),
}));
vi.mock("@propfirm/database", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  withTransaction: (_pool: unknown, work: (transaction: { query: typeof query }) => unknown) =>
    work({ query }),
}));

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

function fixture(adminId = ADMIN_ID, status = "ACTIVE") {
  const getDel = vi
    .fn()
    .mockResolvedValueOnce(
      JSON.stringify({
        sub: adminId,
        purpose: "ADMIN_2FA",
        jti: "one-use-challenge",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
        aud: "propfirm-v2-admin-2fa",
      }),
    )
    .mockResolvedValue(null);
  query.mockImplementation((sql: string) =>
    Promise.resolve({
      rows: sql.includes("FROM admin_identities")
        ? [
            {
              id: adminId,
              status,
              role: "SUPER_ADMIN",
              token_version: "1",
              two_factor_enabled: true,
              totp_secret_encrypted: "enrolled-secret",
            },
          ]
        : [],
      rowCount: 1,
    }),
  );
  const clients = {
    connect: () => Promise.resolve(),
    database: { pool: {}, query },
    redis: { getDel },
  } as unknown as RuntimeClients;
  return { service: new AdminAuthService(clients), getDel };
}

beforeEach(() => {
  vi.stubEnv("APP_ENV", "local");
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("DATABASE_URL", "postgresql://fixture:fixture@localhost/demo");
  vi.stubEnv("REDIS_URL", "redis://localhost:6380");
  vi.stubEnv("LOCAL_ADMIN_PASSWORD_ONLY_ID", ADMIN_ID);
  query.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("local Admin password login", () => {
  it("requires explicit opt-in before consuming a password challenge", async () => {
    vi.stubEnv("LOCAL_ADMIN_PASSWORD_ONLY_ID", undefined);
    const { service, getDel } = fixture();
    await expect(service.completeLocalPasswordLogin("challenge")).rejects.toMatchObject({
      code: "ADMIN_SECOND_FACTOR_INVALID",
    });
    expect(getDel).not.toHaveBeenCalled();
  });

  it.each([
    [OTHER_ID, "ACTIVE"],
    [ADMIN_ID, "SUSPENDED"],
  ])("denies another identity or an inactive account (%s, %s)", async (id, status) => {
    const { service } = fixture(id, status);
    await expect(service.completeLocalPasswordLogin("challenge")).rejects.toMatchObject({
      code: "ADMIN_SECOND_FACTOR_INVALID",
    });
    expect(query.mock.calls.some(([sql]) => sql.includes("INSERT INTO admin_sessions"))).toBe(
      false,
    );
  });

  it("issues normal durable sessions for the selected identity and rejects challenge reuse", async () => {
    const { service } = fixture();
    const session = await service.completeLocalPasswordLogin("challenge");
    expect(session.accessToken).toBeTypeOf("string");
    expect(session.refreshCredential).toBeTypeOf("string");
    expect(query.mock.calls.some(([sql]) => sql.includes("INSERT INTO admin_sessions"))).toBe(true);
    expect(query.mock.calls.some(([, args]) => args?.includes("ADMIN_LOCAL_PASSWORD_LOGIN"))).toBe(
      true,
    );
    await expect(service.completeLocalPasswordLogin("challenge")).rejects.toMatchObject({
      code: "ADMIN_PREAUTH_INVALID",
    });
  });
});
