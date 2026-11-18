import { pathToFileURL } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { createDatabaseClient } from "@propfirm/database";
import {
  ADMIN_TOTP_REWRAP_USAGE,
  adminTotpRewrapFailureCode,
  parseAdminTotpRewrapArguments,
  runAdminTotpRewrapCommand,
} from "../modules/auth/admin/admin-totp-rewrap.js";

/**
 * S-15: re-encrypt every stored admin TOTP seed under the current key id (logic and guarantees in
 * `admin-totp-rewrap.ts`), so a rotated-out key can be removed. Runs where the API configuration
 * is: `node dist/scripts/rewrap-admin-totp.js [--check]` in the API image (rotation steps in
 * RUNBOOK.md). Prints one JSON line of counts. Exit codes: 0 done (or check passed), 1 check
 * failed or a row failed, 2 another run holds the lock or the arguments are wrong (one line on
 * stderr, nothing read or written).
 */
async function main(): Promise<void> {
  try {
    parseAdminTotpRewrapArguments(process.argv.slice(2));
  } catch {
    process.stderr.write(`${ADMIN_TOTP_REWRAP_USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const config = loadApiConfig();
  const database = createDatabaseClient({
    databaseUrl: config.database.url,
    pool: { max: 2, application_name: "prop-venturas-admin-totp-rewrap" },
  });
  try {
    process.exitCode = await runAdminTotpRewrapCommand(process.argv.slice(2), {
      database,
      keyring: config.auth.admin.totpKeyring,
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
    // No stack and no message: only an error code leaves the process.
    process.stderr.write(`ADMIN_TOTP_REWRAP_FAILED: ${adminTotpRewrapFailureCode(error)}\n`);
    process.exitCode = 1;
  }
}
