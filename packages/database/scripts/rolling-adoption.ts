import { writeFile } from "node:fs/promises";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "../src/client/index.js";
import {
  abortFreeze,
  activateRollingAuthority,
  applyAdoption,
  assertAdoptionRunnerGuards,
  buildAdoptionManifest,
  freezeRollingAuthority,
  parseRollingAdoptionArguments,
  readAuthorityState,
  readRunnerFacts,
  verifyAdoption,
} from "../src/operations/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9: guarded adoption runner (design 5, ruling R11).
 *
 *   pnpm --filter @propfirm/database db:rolling-adoption <manifest|freeze|adopt|verify|activate|abort>
 *     --expect-database <name> --expect-migrations <n> [--manifest-sha256 <hex>] [--out <file>]
 *
 * It refuses unless APP_ENV is local (development) or test, the connected database is the named one, the applied migration
 * count is the expected one and (adopt, activate) the reviewed manifest sha256 is given. It prints the database
 * name, the migration count and class counts only: never a connection string, a secret or a row.
 */

const args = parseRollingAdoptionArguments(process.argv.slice(2));
const config = loadDatabaseToolingConfig();
// A distinct application name: the freeze refuses any other backend named prop-venturas-*.
const client = createDatabaseClient({
  databaseUrl: config.databaseUrl,
  pool: { application_name: "rolling-adoption-cli", max: 2 },
});

const print = (value: Record<string, unknown>): void => {
  console.info(JSON.stringify({ event: "ROLLING_ADOPTION", ...value }));
};

try {
  const facts = await readRunnerFacts(client);
  assertAdoptionRunnerGuards({
    command: args.command,
    appEnv: config.appEnv,
    currentDatabase: facts.currentDatabase,
    appliedMigrations: facts.appliedMigrations,
    expectDatabase: args.expectDatabase,
    expectMigrations: args.expectMigrations,
    manifestSha256: args.manifestSha256,
  });
  const header = {
    command: args.command,
    database: facts.currentDatabase,
    migrations: facts.appliedMigrations,
  };
  const phase = (await readAuthorityState(client)).phase;

  if (args.command === "manifest") {
    const built = await buildAdoptionManifest(client.pool);
    if (args.out)
      await writeFile(
        args.out,
        JSON.stringify({ ...built.manifest, manifestSha256: built.manifestSha256 }, null, 2),
      );
    print({
      ...header,
      phase,
      manifestSha256: built.manifestSha256,
      classCounts: built.manifest.classCounts,
      obligations: built.manifest.obligations.length,
      review: {
        lockedWithExposure: built.review.lockedWithExposure.length,
        inFlightPayouts: built.review.inFlightPayouts.length,
        breachProcessing: built.review.breachProcessingAccounts.length,
      },
    });
  } else if (args.command === "freeze") {
    const result = await freezeRollingAuthority(client.pool);
    print({
      ...header,
      phase: result.state.phase,
      watermarkTables: Object.keys(result.watermark.tables).length,
    });
  } else if (args.command === "abort") {
    const state = await abortFreeze(client.pool);
    print({ ...header, phase: state.phase });
  } else if (args.command === "adopt") {
    const built = await buildAdoptionManifest(client.pool);
    const result = await applyAdoption(client.pool, built, {
      expectedSha: args.manifestSha256 as string,
    });
    print({
      ...header,
      phase,
      complete: result.complete,
      adopted: result.adopted.length,
      quarantined: result.quarantined.length,
      already: result.already.length,
      dispositionsWritten: result.dispositionsWritten,
      sweepProcessed: result.sweep?.processed ?? null,
    });
  } else if (args.command === "verify") {
    const built = await buildAdoptionManifest(client.pool);
    const verification = await verifyAdoption(client, { manifest: built });
    print({
      ...header,
      phase,
      ok: verification.ok,
      failures: verification.failures,
      newRows: verification.newRows,
    });
    if (!verification.ok) process.exitCode = 1;
  } else {
    const result = await activateRollingAuthority(client.pool, {
      expectedManifestSha256: args.manifestSha256 as string,
    });
    print({
      ...header,
      result: result.kind,
      phase: result.state.phase,
      generation: result.state.generation,
    });
  }
} catch (error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error ? String(error.code) : "ERROR";
  console.error(
    JSON.stringify({
      event: "ROLLING_ADOPTION_REFUSED",
      code,
      message: error instanceof Error ? error.message : "unknown",
    }),
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
