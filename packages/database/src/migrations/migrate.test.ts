import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  runMigrationCommand,
  UNSHIPPED_DRAFT_MIGRATION_TAGS,
  UnshippedDraftMigrationError,
} from "./migrate.js";
import type { DatabaseToolingConfig } from "@propfirm/config/database-tooling";

interface HistoricalMigrationArtifact {
  readonly path: string;
  readonly sha256: string;
}

interface HistoricalMigration {
  readonly generation: string;
  readonly sql: HistoricalMigrationArtifact;
  readonly snapshot: HistoricalMigrationArtifact;
}

const HISTORICAL_MIGRATIONS: readonly HistoricalMigration[] = [
  {
    generation: "0000",
    sql: {
      path: "0000_database-foundation.sql",
      sha256: "2739c13f3d75e5502677663f21140702cf044b721b5010a17a040edb3c52dacf",
    },
    snapshot: {
      path: "meta/0000_snapshot.json",
      sha256: "b05926bc3f14c106ba8d2a519f17fba9181f762a7a3ea93a91a748ffb09cbadb",
    },
  },
  {
    generation: "0001",
    sql: {
      path: "0001_identity-foundation.sql",
      sha256: "94db5fbad90fef9d8cbba961a47a238a23a1c9fcffb39e8e7325133c11c9b96f",
    },
    snapshot: {
      path: "meta/0001_snapshot.json",
      sha256: "abdf0da35aa0582052b97abf42417081f8d2f52c0786c84305b25460da4ab38e",
    },
  },
  {
    generation: "0002",
    sql: {
      path: "0002_commerce-challenge-foundation.sql",
      sha256: "9605945f913fd4210a396d2c78a945bcbea90e4b82d0e76bd641f242d6bf739e",
    },
    snapshot: {
      path: "meta/0002_snapshot.json",
      sha256: "5677685d9d060fe0df68356c8a11eea4c54451f107a6ec817a7f8acf95087f3d",
    },
  },
  {
    generation: "0003",
    sql: {
      path: "0003_trading-foundation.sql",
      sha256: "04fb4ac9648414a29c21a679c5d50cd2150754d21411a68a2fe82b192fc7990d",
    },
    snapshot: {
      path: "meta/0003_snapshot.json",
      sha256: "5c3457938a8e27fd9e32a73897bc502961f87e4b0a42cd516b9b23915d2b4d26",
    },
  },
  {
    generation: "0004",
    sql: {
      path: "0004_challenge-attempt-core-risk-foundation.sql",
      sha256: "b31f9f5c43140d2174bedaeec9a9f150f9fad7f7e5c5b2934096fcf2acb83f6b",
    },
    snapshot: {
      path: "meta/0004_snapshot.json",
      sha256: "89ffab9cd75270eb21db5d122e382d07d2c559c03fccfbb178ac73a80a3e3e57",
    },
  },
  {
    generation: "0005",
    sql: {
      path: "0005_challenge-risk-enforcement-evidence.sql",
      sha256: "07705bd85e4d383b0971401b115d0e618528a5c71a430027c5f7a7d493ded6d4",
    },
    snapshot: {
      path: "meta/0005_snapshot.json",
      sha256: "6605232b8b2b0cbdaa999bca957949804662f473075faa55b09285508459696f",
    },
  },
  {
    generation: "0006",
    sql: {
      path: "0006_admin-identity-foundation.sql",
      sha256: "6f88d5e02d8ea95ac59e9c00d7330caa79ad83d42f6cb750f3b551cdb3d99938",
    },
    snapshot: {
      path: "meta/0006_snapshot.json",
      sha256: "208df2f76c544656b2adb18252aa5a12b3170ae39039b4b2a6d554e0ca0735dc",
    },
  },
  {
    generation: "0007",
    sql: {
      path: "0007_challenge-review-internal-identity.sql",
      sha256: "e97be6b14cd767d9103272efd8a96bf4dcaa538f0d75efbb7b01d9e6640b426f",
    },
    snapshot: {
      path: "meta/0007_snapshot.json",
      sha256: "d3e103b4b872b9e11d0f8de9e0c30a94ac9a9a9d4d85b29c28ae98f8d4ef5812",
    },
  },
  {
    generation: "0008",
    sql: {
      path: "0008_manual-kyc-foundation.sql",
      sha256: "7b572eba4075b4a97198b682b7a100c9c83bc57b697ed86445739de81af52b95",
    },
    snapshot: {
      path: "meta/0008_snapshot.json",
      sha256: "d12dffbfefa12606415db1fe7adb56ee6a23f5770db85dfe84923244654528f1",
    },
  },
  {
    generation: "0009",
    sql: {
      path: "0009_funded-scaling-foundation.sql",
      sha256: "39181b003fde02c8a4e0e4154765f3d41122a1750cc3505a5ef77bbf76a173b9",
    },
    snapshot: {
      path: "meta/0009_snapshot.json",
      sha256: "a8c2dcb87e762720b5b09039eb49541b2f17f22d6c678519f7acbab469a0de92",
    },
  },
  {
    generation: "0010",
    sql: {
      path: "0010_financial-persistence-closure.sql",
      sha256: "9d55b263f569a0246dcfd69ef85d4e78a7e51bd26f7d2a380209e03a75582d22",
    },
    snapshot: {
      path: "meta/0010_snapshot.json",
      sha256: "47ff3831537fbc79f7e289f510495ce397499541f63b81e5ae81905ca2bf1422",
    },
  },
  {
    generation: "0011",
    sql: {
      path: "0011_challenge-review-request-evidence.sql",
      sha256: "9284e66b72558927adacf3ddcd79b82fe69725ae6881fd48f326e98a35738a21",
    },
    snapshot: {
      path: "meta/0011_snapshot.json",
      sha256: "388336bea1a4ff57078082c45b855c44c8c631a1aa22bb37bc2ac84f4ac85a6f",
    },
  },
  {
    generation: "0012",
    sql: {
      path: "0012_commerce-promotions-foundation.sql",
      sha256: "7861fe9b463ed4a83060071cd7f6faa295f8605d63829897a0b707a588b521e5",
    },
    snapshot: {
      path: "meta/0012_snapshot.json",
      sha256: "470cc930d271e4dc19e355edadbe639466007c45f897e14214e8e3a4f0a1d94b",
    },
  },
  {
    generation: "0013",
    sql: {
      path: "0013_multi-account-checkout-capacity.sql",
      sha256: "1d7b9b61a2a476fc3fd918234d7e8313768494ac086570d243f96aa81d6044b1",
    },
    snapshot: {
      path: "meta/0013_snapshot.json",
      sha256: "2214ac0aa8d644d93f0723ffd850b99a4841de3db43dc6de785617d76af37846",
    },
  },
  {
    generation: "0014",
    sql: {
      path: "0014_auth-token-foundation.sql",
      sha256: "f36ddf50e02567bd475501c80f1c89fc8cecbd025f4a7f091c62e56c1c0ec88b",
    },
    snapshot: {
      path: "meta/0014_snapshot.json",
      sha256: "70d15fdd9723b82acd8e6de66c7bb1be05c2412efe9f85ae50d20ef3e0fe2e12",
    },
  },
  {
    generation: "0015",
    sql: {
      path: "0015_support-refresh-concurrency.sql",
      sha256: "e58bbd4d5b0cf91881ac8a73990a01ab11a0c0fda85b857a98ab7694f5c5f4f1",
    },
    snapshot: {
      path: "meta/0015_snapshot.json",
      sha256: "c40642be77ecb20b14e58e6e7498efa34649c8d9de0e3ccd28c66aa9c3af72e9",
    },
  },
  {
    generation: "0016",
    sql: {
      path: "0016_challenge-reset-orders.sql",
      sha256: "d323601131d778a989abff7fbda321c47dfeb50b98db201172082a6476aeb40a",
    },
    snapshot: {
      path: "meta/0016_snapshot.json",
      sha256: "cab5b49f01397e8a79a693bf766a795c6ac9af30c251617f7688c31bf2d66d4f",
    },
  },
];

async function sha256(path: string): Promise<string> {
  const contents = await readFile(new URL(path, import.meta.url));
  return createHash("sha256").update(contents).digest("hex");
}

const BASE_CONFIG = {
  appEnv: "test",
  databaseUrl: "postgresql://propfirm_v2:test-only@localhost:5433/propfirm_v2_test",
  allowDestructiveTestDatabase: false,
  migrationDeploymentContext: "test",
  migrationLockTimeoutSeconds: 120,
} satisfies Omit<DatabaseToolingConfig, "migrationMode">;

const REAL_MIGRATIONS_FOLDER = fileURLToPath(new URL(".", import.meta.url));

describe("migration command mode", () => {
  it("does not invoke migration application in check mode", async () => {
    const apply = vi.fn<() => Promise<void>>();

    await expect(
      runMigrationCommand(
        { ...BASE_CONFIG, migrationMode: "check" },
        apply,
        REAL_MIGRATIONS_FOLDER,
      ),
    ).resolves.toBe("checked");
    expect(apply).not.toHaveBeenCalled();
  });

  it("invokes migration application in apply mode", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await expect(
      runMigrationCommand(
        { ...BASE_CONFIG, migrationMode: "apply" },
        apply,
        REAL_MIGRATIONS_FOLDER,
      ),
    ).resolves.toBe("applied");
    expect(apply).toHaveBeenCalledOnce();
  });
});

const DRAFT_TAGS = [
  "0059_daily_reference_max_balance_equity",
  "0060_boundary_day_admin_release",
] as const;

async function withJournalFolder<T>(
  tags: readonly string[],
  run: (folder: string) => Promise<T>,
): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "pv-journal-"));
  try {
    await mkdir(join(folder, "meta"));
    await writeFile(
      join(folder, "meta", "_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: tags.map((tag, idx) => ({
          idx,
          version: "7",
          when: 1_700_000_000_000 + idx,
          tag,
          breakpoints: true,
        })),
      }),
    );
    return await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the command to reject");
}

describe("unshipped draft migration guard", () => {
  it.each(["local", "staging", "production"] as const)(
    "refuses apply outside test (%s) while the journal lists a draft",
    async (appEnv) => {
      const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

      await withJournalFolder(["0058_one_step_only", ...DRAFT_TAGS], async (folder) => {
        const error = await captureRejection(
          runMigrationCommand(
            { ...BASE_CONFIG, appEnv, migrationDeploymentContext: appEnv, migrationMode: "apply" },
            apply,
            folder,
            DRAFT_TAGS,
          ),
        );
        expect(error).toBeInstanceOf(UnshippedDraftMigrationError);
        const refusal = error as UnshippedDraftMigrationError;
        expect(refusal.code).toBe("UNSHIPPED_DRAFT_MIGRATION");
        expect(refusal.reason).toBe("APP_ENV_NOT_TEST");
        expect(refusal.tags).toEqual([...DRAFT_TAGS]);
        expect(refusal.message.startsWith("UNSHIPPED_DRAFT_MIGRATION")).toBe(true);
      });
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it("applies in the test environment against a _test database", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await withJournalFolder([...DRAFT_TAGS], async (folder) => {
      await expect(
        runMigrationCommand({ ...BASE_CONFIG, migrationMode: "apply" }, apply, folder, DRAFT_TAGS),
      ).resolves.toBe("applied");
    });
    expect(apply).toHaveBeenCalledOnce();
  });

  it("never reads the journal in check mode", async () => {
    const apply = vi.fn<() => Promise<void>>();

    await expect(
      runMigrationCommand(
        {
          ...BASE_CONFIG,
          appEnv: "local",
          migrationDeploymentContext: "local",
          migrationMode: "check",
        },
        apply,
        join(tmpdir(), "pv-journal-folder-that-does-not-exist"),
      ),
    ).resolves.toBe("checked");
    expect(apply).not.toHaveBeenCalled();
  });

  it("names tags, not environments: a journal without drafts applies in production", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await withJournalFolder(["0057_prop_venturas_rename", "0058_one_step_only"], async (folder) => {
      await expect(
        runMigrationCommand(
          {
            ...BASE_CONFIG,
            appEnv: "production",
            migrationDeploymentContext: "production",
            migrationMode: "apply",
          },
          apply,
          folder,
          DRAFT_TAGS,
        ),
      ).resolves.toBe("applied");
    });
    expect(apply).toHaveBeenCalledOnce();
  });

  it("reports only the draft tags that the journal actually contains", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await withJournalFolder(
      ["0058_one_step_only", "0060_boundary_day_admin_release"],
      async (folder) => {
        const error = await captureRejection(
          runMigrationCommand(
            {
              ...BASE_CONFIG,
              appEnv: "staging",
              migrationDeploymentContext: "staging",
              migrationMode: "apply",
            },
            apply,
            folder,
            DRAFT_TAGS,
          ),
        );
        expect((error as UnshippedDraftMigrationError).tags).toEqual([
          "0060_boundary_day_admin_release",
        ]);
      },
    );
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses the real journal outside the test environment", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    const error = await captureRejection(
      runMigrationCommand(
        {
          ...BASE_CONFIG,
          appEnv: "local",
          migrationDeploymentContext: "local",
          migrationMode: "apply",
        },
        apply,
        REAL_MIGRATIONS_FOLDER,
        ["0063_rolling_billing_foundation"],
      ),
    );
    expect((error as UnshippedDraftMigrationError).code).toBe("UNSHIPPED_DRAFT_MIGRATION");
    expect(apply).not.toHaveBeenCalled();
  });

  it("keeps the draft list empty and the former drafts journaled with their reviewed files", async () => {
    const journal = JSON.parse(
      await readFile(new URL("meta/_journal.json", import.meta.url), "utf8"),
    ) as { entries: { tag: string }[] };
    const tags = journal.entries.map((entry) => entry.tag);

    expect(UNSHIPPED_DRAFT_MIGRATION_TAGS).toHaveLength(0);
    for (const tag of [
      "0059_daily_reference_max_balance_equity",
      "0060_boundary_day_admin_release",
    ]) {
      expect(tags).toContain(tag);
      const sql = await readFile(new URL(`${tag}.sql`, import.meta.url), "utf8");
      expect(sql).not.toContain("SELECT 1;");
    }
  });

  it("is not bypassed by a test deployment context on a non-test APP_ENV", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await withJournalFolder([...DRAFT_TAGS], async (folder) => {
      await expect(
        runMigrationCommand(
          {
            ...BASE_CONFIG,
            appEnv: "local",
            migrationDeploymentContext: "test",
            migrationMode: "apply",
          },
          apply,
          folder,
          DRAFT_TAGS,
        ),
      ).rejects.toMatchObject({ code: "UNSHIPPED_DRAFT_MIGRATION" });
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses APP_ENV=test against a database whose name does not end with _test", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await withJournalFolder([...DRAFT_TAGS], async (folder) => {
      const error = await captureRejection(
        runMigrationCommand(
          {
            ...BASE_CONFIG,
            databaseUrl: "postgresql://propfirm_v2:test-only@localhost:5433/propfirm_v2",
            migrationMode: "apply",
          },
          apply,
          folder,
          DRAFT_TAGS,
        ),
      );
      expect(error).toBeInstanceOf(UnshippedDraftMigrationError);
      expect((error as UnshippedDraftMigrationError).code).toBe("UNSHIPPED_DRAFT_MIGRATION");
      expect((error as UnshippedDraftMigrationError).reason).toBe("TEST_DATABASE_NAME_REQUIRED");
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it("applies APP_ENV=test against a database whose name ends with _test", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await withJournalFolder([...DRAFT_TAGS], async (folder) => {
      await expect(
        runMigrationCommand(
          {
            ...BASE_CONFIG,
            databaseUrl: "postgresql://propfirm_v2:test-only@localhost:5433/propfirm_v2_test",
            migrationMode: "apply",
          },
          apply,
          folder,
          DRAFT_TAGS,
        ),
      ).resolves.toBe("applied");
    });
    expect(apply).toHaveBeenCalledOnce();
  });

  it("fails closed on an unreadable journal", async () => {
    const apply = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    await expect(
      runMigrationCommand(
        { ...BASE_CONFIG, migrationMode: "apply" },
        apply,
        join(tmpdir(), "pv-journal-folder-that-does-not-exist"),
      ),
    ).rejects.toThrow();
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("historical migration immutability", () => {
  for (const migration of HISTORICAL_MIGRATIONS) {
    for (const [kind, artifact] of Object.entries({
      sql: migration.sql,
      snapshot: migration.snapshot,
    })) {
      it(`keeps ${migration.generation} ${kind} unchanged`, async () => {
        const actual = await sha256(artifact.path);

        expect(actual, `${migration.generation} ${kind} changed: ${artifact.path}`).toBe(
          artifact.sha256,
        );
      });
    }
  }
});

describe("payment review nullable evidence migration scope", () => {
  it("only makes the two mismatch-review quantity columns nullable with bounded checks", async () => {
    const migration = await readFile(
      new URL("0019_payment-review-nullable-evidence.sql", import.meta.url),
      "utf8",
    );

    expect(migration).toContain(
      'ALTER TABLE "payment_mismatch_reviews" ALTER COLUMN "expected_asset_quantity" DROP NOT NULL',
    );
    expect(migration).toContain(
      'ALTER TABLE "payment_mismatch_reviews" ALTER COLUMN "received_asset_quantity" DROP NOT NULL',
    );
    expect(migration).toContain(
      'CHECK ("payment_mismatch_reviews"."expected_asset_quantity" IS NULL OR "payment_mismatch_reviews"."expected_asset_quantity" > 0)',
    );
    expect(migration).toContain(
      'CHECK ("payment_mismatch_reviews"."received_asset_quantity" IS NULL OR "payment_mismatch_reviews"."received_asset_quantity" >= 0)',
    );
    expect([...migration.matchAll(/ALTER TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual(
      Array.from({ length: 6 }, () => "payment_mismatch_reviews"),
    );
    expect(migration).not.toMatch(/(?:INSERT|UPDATE|DELETE|CREATE TABLE|DROP TABLE|DROP COLUMN)/i);
  });
});

describe("multi-account checkout migration scope", () => {
  it("creates only platform_limits and challenge_checkouts with safe historical backfill", async () => {
    const migration = await readFile(
      new URL("0013_multi-account-checkout-capacity.sql", import.meta.url),
      "utf8",
    );

    expect([...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "challenge_checkouts",
      "platform_limits",
    ]);
    expect(migration).toContain('INSERT INTO "platform_limits"');
    expect(migration).toContain('FROM "challenge_orders" o');
    expect(migration).toContain('UPDATE "payments" p');
    expect(migration).toContain('CREATE UNIQUE INDEX "payments_challenge_checkout_unique"');
    expect(migration).toContain('ALTER TABLE "payments" DROP COLUMN "challenge_order_id"');
    expect(migration).not.toMatch(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/i);
    expect(migration).not.toMatch(/CREATE\s+TRIGGER/i);
    expect(migration).not.toMatch(/DELETE FROM "?payments"?/i);
  });
});

describe("Support workspace migration scope", () => {
  it("creates exactly the six authorized Support tables", async () => {
    const migration = await readFile(
      new URL("0017_support-workspace-foundation.sql", import.meta.url),
      "utf8",
    );

    expect(
      [...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]).sort(),
    ).toEqual([
      "support_escalations",
      "support_messages",
      "support_teams",
      "support_tickets",
      "ticket_assignments",
      "ticket_status_events",
    ]);
    expect(migration).not.toMatch(
      /support_queues|saved_views|canned_replies|support_attachments|support_presence|support_analytics/,
    );
  });
});

describe("auth-token foundation migration scope", () => {
  it("creates exactly two token tables and adds only bounded previous-refresh evidence", async () => {
    const migration = await readFile(
      new URL("0014_auth-token-foundation.sql", import.meta.url),
      "utf8",
    );

    expect([...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "email_verification_tokens",
      "password_reset_tokens",
    ]);
    expect(migration.match(/CREATE TABLE/g)).toHaveLength(2);
    expect(migration.match(/FOREIGN KEY/g)).toHaveLength(2);
    expect(migration).toContain('UNIQUE("token_hash")');
    expect(migration).not.toMatch(/DROP\s+(?:TABLE|COLUMN)/i);
    expect(
      [...migration.matchAll(/ALTER TABLE "([^"]+)" ADD COLUMN "([^"]+)"/g)].map((match) => [
        match[1],
        match[2],
      ]),
    ).toEqual([
      ["trader_sessions", "previous_refresh_secret_hash"],
      ["trader_sessions", "previous_refresh_rotated_at"],
      ["admin_sessions", "previous_refresh_secret_hash"],
      ["admin_sessions", "previous_refresh_rotated_at"],
    ]);
  });
});

describe("Challenge reset-order migration scope", () => {
  it("creates only the dedicated reset parent and explicit Payment owner", async () => {
    const migration = await readFile(
      new URL("0016_challenge-reset-orders.sql", import.meta.url),
      "utf8",
    );

    expect([...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "challenge_reset_orders",
    ]);
    expect(migration).toContain('ADD COLUMN "challenge_reset_order_id" uuid');
    expect(migration).toContain("'CHALLENGE_RESET'");
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "challenge_reset_orders_valid_attempt_unique"',
    );
    expect(migration).toContain('CREATE UNIQUE INDEX "payments_challenge_reset_order_unique"');
    expect(migration).not.toContain('ALTER TABLE "challenge_orders"');
    expect(migration).not.toMatch(/source_type|source_id/i);
  });
});

describe("Day 10 migration scope", () => {
  it("contains exactly the six locked CREATE TABLE statements", async () => {
    const migration = await readFile(
      new URL("0007_challenge-review-internal-identity.sql", import.meta.url),
      "utf8",
    );

    expect(migration.match(/CREATE TABLE/g)).toHaveLength(6);
    expect([...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "challenge_reviews",
      "security_events",
      "support_agent_permissions",
      "support_agents",
      "support_credentials",
      "support_sessions",
    ]);
  });
});

describe("Day 11 migration scope", () => {
  it("contains exactly the four locked CREATE TABLE statements", async () => {
    const migration = await readFile(
      new URL("0008_manual-kyc-foundation.sql", import.meta.url),
      "utf8",
    );

    expect(migration.match(/CREATE TABLE/g)).toHaveLength(4);
    expect([...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "kyc_cases",
      "kyc_documents",
      "kyc_reviews",
      "kyc_submissions",
    ]);
  });
});

describe("Day 12 migration scope", () => {
  it("contains exactly the eight locked CREATE TABLE statements", async () => {
    const migration = await readFile(
      new URL("0009_funded-scaling-foundation.sql", import.meta.url),
      "utf8",
    );

    expect(migration.match(/CREATE TABLE/g)).toHaveLength(8);
    expect([...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "funded_account_instances",
      "funded_accounts",
      "funded_mode_selections",
      "scaling_cycles",
      "scaling_generations",
      "scaling_progress",
      "scaling_reviews",
      "scaling_target_operations",
    ]);
    expect(migration).not.toContain('CREATE TABLE "funded_resets"');
  });
});

describe("Day 13 migration scope", () => {
  it("contains exactly the twelve locked CREATE TABLE statements", async () => {
    const migration = await readFile(
      new URL("0010_financial-persistence-closure.sql", import.meta.url),
      "utf8",
    );

    expect(migration.match(/CREATE TABLE/g)).toHaveLength(12);
    expect(
      [...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]).sort(),
    ).toEqual([
      "balance_adjustments",
      "funded_resets",
      "ledger_entries",
      "ledger_transactions",
      "payment_events",
      "payment_mismatch_reviews",
      "payments",
      "payout_provider_transfers",
      "payout_requests",
      "payout_reviews",
      "payout_status_events",
      "refunds",
    ]);
  });
});

describe("Day 14 migration scope", () => {
  it("contains exactly the locked review-request evidence table", async () => {
    const migration = await readFile(
      new URL("0011_challenge-review-request-evidence.sql", import.meta.url),
      "utf8",
    );

    expect(migration.match(/CREATE TABLE/g)).toHaveLength(1);
    expect([...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "challenge_review_requests",
    ]);
    expect(migration.match(/FOREIGN KEY/g)).toHaveLength(1);
    expect(migration).not.toContain("CREATE INDEX");
  });
});

describe("Day 17 migration scope", () => {
  it("contains exactly the eight locked Commerce promotion tables", async () => {
    const migration = await readFile(
      new URL("0012_commerce-promotions-foundation.sql", import.meta.url),
      "utf8",
    );

    expect(migration.match(/CREATE TABLE/g)).toHaveLength(8);
    expect(
      [...migration.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]).sort(),
    ).toEqual([
      "affiliate_attributions",
      "affiliate_codes",
      "affiliate_commissions",
      "affiliate_profiles",
      "coupon_account_sizes",
      "coupon_challenge_types",
      "coupon_redemptions",
      "coupons",
    ]);
    expect(migration.match(/FOREIGN KEY/g)).toHaveLength(17);
    expect(migration).not.toContain("ON DELETE cascade");
  });
});

const LIFECYCLE_TABLES = [
  "account_activity_events",
  "account_lifecycle_accounts",
  "account_lifecycle_adoptions",
  "account_lifecycle_holds",
  "account_lifecycles",
  "account_liquidation_attempts",
  "account_liquidation_intents",
  "evaluation_qualification_reconciliations",
  "evaluation_qualifications",
  "payout_proceed_authorizations",
  "payout_settlement_evidence",
] as const;

function leadingKeyword(statement: string): string {
  const text = statement.replace(/\s+/g, " ").trim();
  const keywords = [
    "CREATE CONSTRAINT TRIGGER",
    "CREATE UNIQUE INDEX",
    "CREATE INDEX",
    "CREATE TABLE",
    "CREATE FUNCTION",
    "CREATE TRIGGER",
    "ALTER TABLE",
    "REVOKE",
  ];
  return keywords.find((keyword) => text.startsWith(keyword)) ?? text.split(" ")[0] ?? "";
}

describe("account lifecycle foundation migration scope", () => {
  async function loadStatements(): Promise<{ text: string; statements: string[] }> {
    const text = await readFile(
      new URL("0061_account_lifecycle_foundation.sql", import.meta.url),
      "utf8",
    );
    const statements = text.split("--> statement-breakpoint").map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    );
    return { text, statements };
  }

  it("has exactly the 105 designed statements and nothing else", async () => {
    const { statements } = await loadStatements();
    const counts = new Map<string, number>();
    for (const statement of statements) {
      const keyword = leadingKeyword(statement);
      counts.set(keyword, (counts.get(keyword) ?? 0) + 1);
    }

    expect(statements).toHaveLength(105);
    expect(statements.every((statement) => statement.length > 0)).toBe(true);
    expect(Object.fromEntries([...counts].sort())).toEqual({
      "ALTER TABLE": 29,
      "CREATE CONSTRAINT TRIGGER": 1,
      "CREATE FUNCTION": 16,
      "CREATE INDEX": 6,
      "CREATE TABLE": 11,
      "CREATE TRIGGER": 22,
      "CREATE UNIQUE INDEX": 2,
      REVOKE: 18,
    });
  });

  it("creates exactly the eleven lifecycle tables", async () => {
    const { text } = await loadStatements();

    expect([...text.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]).sort()).toEqual([
      ...LIFECYCLE_TABLES,
    ]);
  });

  it("only adds foreign keys to the new tables, with no cascading actions", async () => {
    const { text, statements } = await loadStatements();
    const alters = statements.filter((statement) => statement.startsWith("ALTER TABLE"));

    expect(alters).toHaveLength(29);
    for (const alter of alters) {
      const target = /^ALTER TABLE "([^"]+)" ADD CONSTRAINT "[^"]+" FOREIGN KEY/.exec(alter);
      expect(target, alter).not.toBeNull();
      expect(LIFECYCLE_TABLES).toContain(target?.[1]);
    }
    const references = text.match(/REFERENCES [^;]*;/g) ?? [];
    expect(references).toHaveLength(29);
    for (const reference of references) {
      expect(reference.endsWith("ON DELETE no action ON UPDATE no action;")).toBe(true);
    }
    expect(text.toLowerCase()).not.toContain("cascade");
    expect(text.toLowerCase()).not.toContain("set null");
    expect(text.toLowerCase()).not.toContain("set default");
  });

  it("stays additive: no destructive statements, no truncate trigger, no naive timestamps", async () => {
    const { text, statements } = await loadStatements();
    const forbidden = [
      "DROP",
      "INSERT",
      "UPDATE",
      "DELETE",
      "TRUNCATE",
      "CREATE OR REPLACE",
      "DO",
      "DISABLE",
      "ENABLE",
    ];

    for (const statement of statements) {
      const keyword = leadingKeyword(statement);
      expect(forbidden).not.toContain(keyword);
    }
    expect(text).not.toContain("BEFORE TRUNCATE");
    expect(text).not.toContain("timestamp without time zone");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("mirrors no subscription expiry on any table", async () => {
    const { statements } = await loadStatements();

    for (const statement of statements.filter((item) => item.startsWith("CREATE TABLE"))) {
      const columns = [...statement.matchAll(/^\t"([a-z_]+)" /gm)].map((match) => match[1]);
      for (const column of columns) {
        expect(column).not.toMatch(/paid_through|expires_at|expiry|unpaid_deadline/);
      }
    }
  });

  it("pins the search path and revokes execute for every new function", async () => {
    const { statements } = await loadStatements();
    const functions = statements.filter((statement) => statement.startsWith("CREATE FUNCTION"));

    expect(functions).toHaveLength(16);
    for (const statement of functions) {
      const name = /^CREATE FUNCTION public\.([a-z_]+)\(\)/.exec(statement)?.[1];
      expect(name).toBeDefined();
      expect(statement).toContain("SET search_path = pg_catalog, public");
      const position = statements.indexOf(statement);
      expect(statements[position + 1]).toBe(`REVOKE ALL ON FUNCTION public.${name}() FROM PUBLIC;`);
    }
  });

  it("attaches the shared append-only guard seven times with unique trigger names", async () => {
    const { text, statements } = await loadStatements();
    const triggers = statements.filter((statement) =>
      /^CREATE (CONSTRAINT )?TRIGGER/.test(statement),
    );
    const names = triggers.map(
      (statement) => /^CREATE (?:CONSTRAINT )?TRIGGER ([a-z_]+)/.exec(statement)?.[1],
    );

    expect(triggers).toHaveLength(23);
    expect(new Set(names).size).toBe(23);
    expect(text.match(/EXECUTE FUNCTION public\.guard_append_only_audit\(\)/g)).toHaveLength(7);
  });

  it("revokes table privileges once for the guarded and once for the insert-only tables", async () => {
    const { statements } = await loadStatements();
    const tableRevokes = statements.filter((statement) =>
      /^REVOKE (DELETE|UPDATE)/.test(statement),
    );

    expect(tableRevokes).toHaveLength(2);
    expect(tableRevokes.map((statement) => statement.match(/public\.[a-z_]+/g)?.length)).toEqual([
      4, 7,
    ]);
  });

  it("is journaled as the contiguous, strictly increasing final entry", async () => {
    const journal = JSON.parse(
      await readFile(new URL("meta/_journal.json", import.meta.url), "utf8"),
    ) as {
      entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
    };
    const entries = journal.entries;

    expect(entries).toHaveLength(71);
    entries.forEach((entry, index) => {
      expect(entry.idx).toBe(index);
      if (index > 0) expect(entry.when).toBeGreaterThan(entries[index - 1]?.when ?? 0);
    });
    expect(entries[61]).toEqual({
      idx: 61,
      version: "7",
      when: 1793611200000,
      tag: "0061_account_lifecycle_foundation",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0061_account_lifecycle_foundation.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[62]).toEqual({
      idx: 62,
      version: "7",
      when: 1793697600000,
      tag: "0062_lifecycle_close_reasons",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0062_lifecycle_close_reasons.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[63]).toEqual({
      idx: 63,
      version: "7",
      when: 1793784000000,
      tag: "0063_rolling_billing_foundation",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0063_rolling_billing_foundation.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[64]).toEqual({
      idx: 64,
      version: "7",
      when: 1793870400000,
      tag: "0064_two_step_funded_activation_witness",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0064_two_step_funded_activation_witness.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[65]).toEqual({
      idx: 65,
      version: "7",
      when: 1793956800000,
      tag: "0065_affiliate_first_purchase_authority",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0065_affiliate_first_purchase_authority.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[66]).toEqual({
      idx: 66,
      version: "7",
      when: 1794043200000,
      tag: "0066_lifecycle_adoption_authority",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0066_lifecycle_adoption_authority.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[67]).toEqual({
      idx: 67,
      version: "7",
      when: 1794129600000,
      tag: "0067_nowpayments_incoming_provider",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0067_nowpayments_incoming_provider.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[68]).toEqual({
      idx: 68,
      version: "7",
      when: 1794216000000,
      tag: "0068_retire_legacy_billing_write_paths",
      breakpoints: true,
    });
    expect(entries[68]!.when - entries[67]!.when).toBe(86_400_000);
    await expect(
      readFile(new URL("0068_retire_legacy_billing_write_paths.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[69]).toEqual({
      idx: 69,
      version: "7",
      when: 1794302400000,
      tag: "0069_trader_profile_name_encryption",
      breakpoints: true,
    });
    await expect(
      readFile(new URL("0069_trader_profile_name_encryption.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
    expect(entries[70]).toEqual({
      idx: 70,
      version: "7",
      when: 1794388800000,
      tag: "0070_payout_resolution_single_use",
      breakpoints: true,
    });
    expect(entries[70]!.when - entries[69]!.when).toBe(86_400_000);
    await expect(
      readFile(new URL("0070_payout_resolution_single_use.sql", import.meta.url), "utf8"),
    ).resolves.toBeTruthy();
  });
});

describe("legacy billing seal migration scope (0068)", () => {
  async function loadStatements(): Promise<string[]> {
    const text = await readFile(
      new URL("0068_retire_legacy_billing_write_paths.sql", import.meta.url),
      "utf8",
    );
    return text.split("--> statement-breakpoint").map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    );
  }

  it("is a forward-only seal: functions, triggers and comments, no DML, DROP or trigger disabling", async () => {
    const statements = await loadStatements();
    const keywords = new Map<string, number>();
    for (const statement of statements) {
      const keyword = statement.split(/\s+/).slice(0, 2).join(" ").toUpperCase();
      keywords.set(keyword, (keywords.get(keyword) ?? 0) + 1);
    }
    expect(Object.fromEntries(keywords)).toEqual({
      "CREATE FUNCTION": 3,
      "REVOKE ALL": 3,
      "CREATE TRIGGER": 7,
      "COMMENT ON": 11,
    });
    const text = statements.join("\n");
    expect(text).not.toMatch(/INSERT INTO|DELETE FROM|DROP |TRUNCATE|DISABLE TRIGGER|ALTER TABLE/i);
    expect(text).toContain("LEGACY_BILLING_WRITE_RETIRED");
    expect(text).toContain("propfirm.legacy_history_fixture");
    expect(text).toContain("_test_vitest_[a-f0-9]{16}$");
  });
});
