import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  UnsafeTestDatabaseError,
} from "./index.js";
import type { DestructiveTestDatabaseAuthorization, IsolatedTestDatabase } from "./index.js";

type TestEnvironment = Readonly<Record<string, string | undefined>>;

const maintenancePoolMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  end: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
}));
const isolatedClientMocks = vi.hoisted(() => ({
  close: vi.fn(),
  create: vi.fn(),
  query: vi.fn(),
}));
const migrationMocks = vi.hoisted(() => ({
  apply: vi.fn(),
}));

vi.mock("pg", () => ({
  Pool: class MockPool {
    readonly connect = maintenancePoolMocks.connect;
    readonly end = maintenancePoolMocks.end;
  },
}));

vi.mock("../client/index.js", () => ({
  createDatabaseClient: isolatedClientMocks.create,
}));

vi.mock("../migrations/migrate.js", () => ({
  applyMigrations: migrationMocks.apply,
}));

const TEST_TOOLING_ENVIRONMENT = {
  APP_ENV: "test",
  DATABASE_URL: "postgresql://propfirm_v2:test-only@localhost:5433/propfirm_v2_test",
  MIGRATION_MODE: "apply",
  MIGRATION_DEPLOYMENT_CONTEXT: "test",
} satisfies TestEnvironment;

function loadTestConfig(overrides: TestEnvironment = {}) {
  return loadDatabaseToolingConfig({ ...TEST_TOOLING_ENVIRONMENT, ...overrides });
}

describe("isolated test database safety", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    maintenancePoolMocks.connect.mockResolvedValue({
      query: maintenancePoolMocks.query,
      release: maintenancePoolMocks.release,
    });
    maintenancePoolMocks.query.mockImplementation((text: string) =>
      Promise.resolve({
        rows:
          text === "SELECT current_database() AS current_database"
            ? [{ current_database: "postgres" }]
            : [],
      }),
    );
    maintenancePoolMocks.end.mockResolvedValue(undefined);
    isolatedClientMocks.close.mockResolvedValue(undefined);
    isolatedClientMocks.create.mockImplementation((options: { readonly databaseUrl: string }) => {
      const databaseName = decodeURIComponent(new URL(options.databaseUrl).pathname.slice(1));
      isolatedClientMocks.query.mockResolvedValue({
        rows: [{ current_database: databaseName }],
      });

      return {
        close: isolatedClientMocks.close,
        db: {},
        pool: {},
        query: isolatedClientMocks.query,
      };
    });
    migrationMocks.apply.mockResolvedValue(undefined);
  });

  it("authorizes destructive tooling only when the explicit marker is true", () => {
    expect(() =>
      authorizeDestructiveTestDatabase(loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" })),
    ).not.toThrow();
  });

  it.each([undefined, "false"])(
    "refuses a missing or false destructive authorization marker: %s",
    (marker) => {
      expect(() =>
        authorizeDestructiveTestDatabase(
          loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: marker }),
        ),
      ).toThrow(UnsafeTestDatabaseError);
    },
  );

  it("refuses destructive tooling outside APP_ENV=test", () => {
    expect(() =>
      authorizeDestructiveTestDatabase(
        loadTestConfig({
          APP_ENV: "local",
          ALLOW_DESTRUCTIVE_TEST_DATABASE: "true",
          MIGRATION_DEPLOYMENT_CONTEXT: "local",
        }),
      ),
    ).toThrow(UnsafeTestDatabaseError);
  });

  it.each(["propfirm_v2", "postgres", "template0", "template1", "propfirm-v2_test"])(
    "refuses a non-isolated or protected database name: %s",
    (databaseName) => {
      expect(() =>
        authorizeDestructiveTestDatabase(
          loadTestConfig({
            ALLOW_DESTRUCTIVE_TEST_DATABASE: "true",
            DATABASE_URL: `postgresql://propfirm_v2:test-only@localhost:5433/${databaseName}`,
          }),
        ),
      ).toThrow(UnsafeTestDatabaseError);
    },
  );

  it("refuses a structurally fabricated destructive authorization", async () => {
    const fabricated = Object.freeze({}) as unknown as DestructiveTestDatabaseAuthorization;

    await expect(
      createIsolatedTestDatabase({ authorization: fabricated, migrationsFolder: "unused" }),
    ).rejects.toThrow(UnsafeTestDatabaseError);
  });

  it("refuses CREATE DATABASE when the maintenance connection reports another database", async () => {
    maintenancePoolMocks.query.mockResolvedValue({
      rows: [{ current_database: "unexpected_maintenance_database" }],
    });
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );

    await expect(
      createIsolatedTestDatabase({ authorization, migrationsFolder: "unused" }),
    ).rejects.toThrow("Current database does not match the authorized target: postgres");

    expect(maintenancePoolMocks.query).toHaveBeenCalledOnce();
    expect(maintenancePoolMocks.query).toHaveBeenCalledWith(
      "SELECT current_database() AS current_database",
      [],
    );
    expect(maintenancePoolMocks.release).toHaveBeenCalledOnce();
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("does not drop an isolated database until its application client is closed", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    await expect(database.destroy()).rejects.toThrow(
      "Isolated test database client must be closed before database destruction",
    );
    expect(
      maintenancePoolMocks.query.mock.calls.some(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toBe(false);

    await database.close();
    await database.destroy();

    const dropCall = maintenancePoolMocks.query.mock.calls.find(([text]) =>
      String(text).startsWith("DROP DATABASE"),
    );
    const dropCallOrder = maintenancePoolMocks.query.mock.invocationCallOrder.find(
      (_, index) => maintenancePoolMocks.query.mock.calls[index] === dropCall,
    );

    expect(dropCall?.[0]).toBe(`DROP DATABASE "${database.databaseName}"`);
    expect(isolatedClientMocks.close.mock.invocationCallOrder[0]).toBeLessThan(dropCallOrder ?? 0);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("refuses reset with a structurally fabricated database capability", async () => {
    const fabricated = Object.freeze({}) as unknown as IsolatedTestDatabase;

    await expect(resetDatabaseTables(fabricated)).rejects.toThrow(UnsafeTestDatabaseError);
  });
});
