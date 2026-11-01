import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, reject, resolve };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }

  throw new Error("Expected promise to reject");
}

describe("isolated test database safety", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.stubEnv("PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES", undefined);
    vi.stubEnv("PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES", "false");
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

  it("closes the application client before dropping without FORCE", async () => {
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

    expect(dropCall?.[0]).toBe(`DROP DATABASE IF EXISTS "${database.databaseName}"`);
    expect(dropCall?.[0]).not.toContain("FORCE");
    expect(isolatedClientMocks.close.mock.invocationCallOrder[0]).toBeLessThan(dropCallOrder ?? 0);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("does not inject development-only migration authority into isolated connections", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });
    const options = isolatedClientMocks.create.mock.calls[0]![0] as { databaseUrl: string };
    const parsed = new URL(options.databaseUrl);
    expect(parsed.pathname).toBe(`/${database.databaseName}`);
    expect(parsed.searchParams.get("options")).toBeNull();
    await database.close();
    await database.destroy();
  });

  it.each([
    "PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES",
    "PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES",
  ])(
    "retains factory-created databases with explicit evidence-retention opt-in via %s",
    async (key) => {
      vi.stubEnv(key, "true");
      const authorization = authorizeDestructiveTestDatabase(
        loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
      );
      const database = await createIsolatedTestDatabase({
        authorization,
        migrationsFolder: "unused",
      });
      await expect(database.destroy()).rejects.toThrow("client must be closed");
      await database.close();
      await database.destroy();
      await database.destroy();
      expect(
        maintenancePoolMocks.query.mock.calls.some(([text]) =>
          String(text).startsWith("DROP DATABASE"),
        ),
      ).toBe(false);
      expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
      expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
    },
  );

  it("retains failed factory initialization without hiding the original error", async () => {
    vi.stubEnv("PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES", "true");
    const primaryError = new Error("migration failed");
    migrationMocks.apply.mockRejectedValue(primaryError);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    await expect(
      createIsolatedTestDatabase({ authorization, migrationsFolder: "unused" }),
    ).rejects.toBe(primaryError);
    expect(
      maintenancePoolMocks.query.mock.calls.some(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toBe(false);
    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("makes repeated destruction idempotent after successful cleanup", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    await database.close();
    await database.destroy();
    await database.destroy();

    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("makes sequential close calls idempotent", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    await database.close();
    await database.close();

    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
  });

  it("coalesces concurrent close calls into the same underlying close", async () => {
    const close = deferred<void>();
    isolatedClientMocks.close.mockReturnValue(close.promise);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    const firstClose = database.close();
    const secondClose = database.close();

    expect(firstClose).toBe(secondClose);
    expect(isolatedClientMocks.close).not.toHaveBeenCalled();

    close.resolve();
    await Promise.all([firstClose, secondClose]);

    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
  });

  it("retains a failed close promise without marking the client closed or retrying", async () => {
    const closeError = new Error("pool close failed");
    isolatedClientMocks.close.mockRejectedValue(closeError);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    const firstClose = database.close();
    const secondClose = database.close();
    const results = await Promise.allSettled([firstClose, secondClose]);

    expect(firstClose).toBe(secondClose);
    expect(results).toEqual([
      { status: "rejected", reason: closeError },
      { status: "rejected", reason: closeError },
    ]);
    await expect(database.close()).rejects.toBe(closeError);
    await expect(database.destroy()).rejects.toThrow(
      "Isolated test database client must be closed before database destruction",
    );
    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
  });

  it("uses the client close promise when a connecting client fails without a remove event", async () => {
    const connectionError = new Error("connection establishment failed");
    const connect = vi.fn().mockRejectedValue(connectionError);
    isolatedClientMocks.create.mockImplementation((options: { readonly databaseUrl: string }) => {
      const databaseName = decodeURIComponent(new URL(options.databaseUrl).pathname.slice(1));
      isolatedClientMocks.query.mockResolvedValue({
        rows: [{ current_database: databaseName }],
      });

      return {
        close: isolatedClientMocks.close,
        db: {},
        pool: { connect, totalCount: 1 },
        query: isolatedClientMocks.query,
      };
    });
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    await expect(database.client.pool.connect()).rejects.toBe(connectionError);
    await database.close();
    await database.destroy();

    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
  });

  it("rejects destroy while close is unresolved and never drops before close succeeds", async () => {
    const close = deferred<void>();
    isolatedClientMocks.close.mockReturnValue(close.promise);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    const closePromise = database.close();
    await expect(database.destroy()).rejects.toThrow(
      "Isolated test database client must be closed before database destruction",
    );

    expect(
      maintenancePoolMocks.query.mock.calls.some(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toBe(false);

    close.resolve();
    await closePromise;
    await database.destroy();

    const dropCallOrder = maintenancePoolMocks.query.mock.invocationCallOrder.find((_, index) =>
      String(maintenancePoolMocks.query.mock.calls[index]?.[0]).startsWith("DROP DATABASE"),
    );
    expect(isolatedClientMocks.close.mock.invocationCallOrder[0]).toBeLessThan(dropCallOrder ?? 0);
  });

  it("coalesces concurrent destruction into one cleanup operation", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });

    await database.close();
    const firstDestroy = database.destroy();
    const secondDestroy = database.destroy();
    await Promise.all([firstDestroy, secondDestroy]);

    expect(firstDestroy).toBe(secondDestroy);
    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("treats an already-absent generated database as successful cleanup", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });
    maintenancePoolMocks.query.mockImplementation((text: string) => {
      if (text.startsWith("DROP DATABASE")) {
        return Promise.reject(
          Object.assign(new Error("database does not exist"), { code: "3D000" }),
        );
      }

      return Promise.resolve({ rows: [{ current_database: "postgres" }] });
    });

    await database.close();
    await expect(database.destroy()).resolves.toBeUndefined();
    await expect(database.destroy()).resolves.toBeUndefined();

    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("continues to surface unrelated PostgreSQL cleanup errors", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });
    const permissionError = Object.assign(new Error("permission denied"), { code: "42501" });
    maintenancePoolMocks.query.mockImplementation((text: string) => {
      if (text.startsWith("DROP DATABASE")) {
        return Promise.reject(permissionError);
      }

      return Promise.resolve({ rows: [{ current_database: "postgres" }] });
    });

    await database.close();
    await expect(database.destroy()).rejects.toBe(permissionError);
    await expect(database.destroy()).rejects.toBe(permissionError);

    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("surfaces an active-database lifecycle error without forcing or retrying", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });
    const activeDatabaseError = Object.assign(new Error("database is being accessed"), {
      code: "55006",
    });
    maintenancePoolMocks.query.mockImplementation((text: string) => {
      if (text.startsWith("DROP DATABASE")) {
        return Promise.reject(activeDatabaseError);
      }

      return Promise.resolve({ rows: [{ current_database: "postgres" }] });
    });

    await database.close();
    await expect(database.destroy()).rejects.toBe(activeDatabaseError);
    await expect(database.destroy()).rejects.toBe(activeDatabaseError);

    const dropCalls = maintenancePoolMocks.query.mock.calls.filter(([text]) =>
      String(text).startsWith("DROP DATABASE"),
    );
    expect(dropCalls).toHaveLength(1);
    expect(dropCalls[0]?.[0]).toBe(`DROP DATABASE IF EXISTS "${database.databaseName}"`);
    expect(dropCalls[0]?.[0]).not.toContain("FORCE");
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("refuses DROP when the maintenance connection identity changes", async () => {
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );
    const database = await createIsolatedTestDatabase({
      authorization,
      migrationsFolder: "unused",
    });
    maintenancePoolMocks.query.mockResolvedValue({
      rows: [{ current_database: "unexpected_maintenance_database" }],
    });

    await database.close();
    await expect(database.destroy()).rejects.toThrow(
      "Current database does not match the authorized target: postgres",
    );

    expect(
      maintenancePoolMocks.query.mock.calls.some(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toBe(false);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("preserves a creation failure when every cleanup stage succeeds", async () => {
    const primaryError = new Error("migration failed");
    migrationMocks.apply.mockRejectedValue(primaryError);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );

    await expect(
      createIsolatedTestDatabase({ authorization, migrationsFolder: "unused" }),
    ).rejects.toBe(primaryError);

    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("preserves creation and client-close cleanup failures", async () => {
    const primaryError = new Error("migration failed");
    const closeError = new Error("client close failed");
    migrationMocks.apply.mockRejectedValue(primaryError);
    isolatedClientMocks.close.mockRejectedValue(closeError);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );

    const error = await rejectionOf(
      createIsolatedTestDatabase({ authorization, migrationsFolder: "unused" }),
    );

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([primaryError, closeError]);
    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("preserves creation and DROP cleanup failures", async () => {
    const primaryError = new Error("migration failed");
    const dropError = Object.assign(new Error("drop failed"), { code: "42501" });
    migrationMocks.apply.mockRejectedValue(primaryError);
    maintenancePoolMocks.query.mockImplementation((text: string) => {
      if (text.startsWith("DROP DATABASE")) {
        return Promise.reject(dropError);
      }

      return Promise.resolve({ rows: [{ current_database: "postgres" }] });
    });
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );

    const error = await rejectionOf(
      createIsolatedTestDatabase({ authorization, migrationsFolder: "unused" }),
    );

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([primaryError, dropError]);
    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("preserves creation and maintenance-pool cleanup failures", async () => {
    const primaryError = new Error("migration failed");
    const maintenanceCloseError = new Error("maintenance pool close failed");
    migrationMocks.apply.mockRejectedValue(primaryError);
    maintenancePoolMocks.end.mockRejectedValue(maintenanceCloseError);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );

    const error = await rejectionOf(
      createIsolatedTestDatabase({ authorization, migrationsFolder: "unused" }),
    );

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([primaryError, maintenanceCloseError]);
    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
  });

  it("attempts every cleanup stage and preserves all failures after creation fails", async () => {
    const primaryError = new Error("migration failed");
    const closeError = new Error("client close failed");
    const dropError = Object.assign(new Error("drop failed"), { code: "42501" });
    const maintenanceCloseError = new Error("maintenance pool close failed");
    migrationMocks.apply.mockRejectedValue(primaryError);
    isolatedClientMocks.close.mockRejectedValue(closeError);
    maintenancePoolMocks.query.mockImplementation((text: string) => {
      if (text.startsWith("DROP DATABASE")) {
        return Promise.reject(dropError);
      }

      return Promise.resolve({ rows: [{ current_database: "postgres" }] });
    });
    maintenancePoolMocks.end.mockRejectedValue(maintenanceCloseError);
    const authorization = authorizeDestructiveTestDatabase(
      loadTestConfig({ ALLOW_DESTRUCTIVE_TEST_DATABASE: "true" }),
    );

    const error = await rejectionOf(
      createIsolatedTestDatabase({ authorization, migrationsFolder: "unused" }),
    );

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([
      primaryError,
      closeError,
      dropError,
      maintenanceCloseError,
    ]);
    expect(isolatedClientMocks.close).toHaveBeenCalledOnce();
    expect(
      maintenancePoolMocks.query.mock.calls.filter(([text]) =>
        String(text).startsWith("DROP DATABASE"),
      ),
    ).toHaveLength(1);
    expect(maintenancePoolMocks.end).toHaveBeenCalledOnce();
  });

  it("refuses reset with a structurally fabricated database capability", async () => {
    const fabricated = Object.freeze({}) as unknown as IsolatedTestDatabase;

    await expect(resetDatabaseTables(fabricated)).rejects.toThrow(UnsafeTestDatabaseError);
  });
});
