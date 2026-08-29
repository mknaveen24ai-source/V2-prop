import { describe, expect, it, vi } from "vitest";
import { runMigrationCommand } from "./migrate.js";
import type { DatabaseToolingConfig } from "@propfirm/config/database-tooling";

const BASE_CONFIG = {
  appEnv: "test",
  databaseUrl: "postgresql://propfirm_v2:test-only@localhost:5433/propfirm_v2_test",
  allowDestructiveTestDatabase: false,
  migrationDeploymentContext: "test",
} satisfies Omit<DatabaseToolingConfig, "migrationMode">;

describe("migration command mode", () => {
  it("does not invoke migration application in check mode", async () => {
    const apply = vi.fn<() => Promise<void>>();

    await expect(
      runMigrationCommand({ ...BASE_CONFIG, migrationMode: "check" }, apply),
    ).resolves.toBe("checked");
    expect(apply).not.toHaveBeenCalled();
  });

  it("invokes migration application in apply mode", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await expect(
      runMigrationCommand({ ...BASE_CONFIG, migrationMode: "apply" }, apply),
    ).resolves.toBe("applied");
    expect(apply).toHaveBeenCalledOnce();
  });
});
