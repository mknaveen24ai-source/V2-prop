import { pathToFileURL } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { createDatabaseClient } from "@propfirm/database";
import {
  KYC_FILES_BACKFILL_USAGE,
  failureCode,
  parseKycFilesBackfillArguments,
  runKycFilesBackfillCommand,
} from "../modules/compliance/infrastructure/kyc-file-backfill.js";

/**
 * KYC-FILES: seal existing raw KYC document files with the KYC keyring (logic and guarantees in
 * `kyc-file-backfill.ts`). Runs where the API configuration and the KYC volume are:
 * `node dist/scripts/kyc-files-backfill.js [--check | --rewrap]` in the API image, with the backup
 * service stopped. Prints one JSON line of counts. Exit codes: 0 done (or check passed), 1 check
 * failed or a write failed, 2 another run holds the lock or the arguments are wrong (one line on
 * stderr, no stack trace, nothing read or written).
 */
async function main(): Promise<void> {
  try {
    parseKycFilesBackfillArguments(process.argv.slice(2));
  } catch {
    process.stderr.write(`${KYC_FILES_BACKFILL_USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const config = loadApiConfig();
  const database = createDatabaseClient({
    databaseUrl: config.database.url,
    pool: { max: 2, application_name: "prop-venturas-kyc-files-backfill" },
  });
  try {
    process.exitCode = await runKycFilesBackfillCommand(process.argv.slice(2), {
      database,
      keyring: config.dataProtection.kyc.keyring,
      storageRoot: config.dataProtection.kyc.storageRoot,
      write: (line) => process.stdout.write(`${line}\n`),
      warn: (line) => process.stderr.write(`${line}\n`),
    });
  } finally {
    await database.close();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    // No stack and no message: they can name absolute paths (case and document ids).
    process.stderr.write(`KYC_FILES_BACKFILL_FAILED: ${failureCode(error)}\n`);
    process.exitCode = 1;
  }
}
