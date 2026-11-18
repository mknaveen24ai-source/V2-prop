import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { loadApiConfig, type DataKeyring } from "@propfirm/config/server";
import type { QueryResultRow } from "@propfirm/database";
import { decryptTotpSecret } from "../../modules/auth/shared/auth-crypto.js";
import { RuntimeClients } from "../infrastructure/runtime-clients.js";

/**
 * S-15 (design 5): before serving, in every environment, the API proves that its admin TOTP
 * keyring can read the stored seeds. It refuses to start when a stored value names a key id that is
 * not configured, or when the key configured for an id (or for legacy values without an id) cannot
 * decrypt one value stored under it: right id, wrong material would otherwise lock admins out and
 * write new seeds under a reused id. Empty tables pass. Errors and logs name a table and a key id
 * only (a key id is not a secret), never a value.
 */
export type AdminTotpTable = "admin_identities" | "admin_invitations";
export type AdminTotpKeyCounts = Readonly<Record<AdminTotpTable, Readonly<Record<string, number>>>>;

export class AdminTotpKeySelfTestError extends Error {
  override readonly name = "AdminTotpKeySelfTestError";
  readonly code = "TOTP_KEY_SELF_TEST_FAILED";
}

interface Queryable {
  query<Row extends QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ rows: Row[] }>;
}

export const ADMIN_TOTP_TABLES: readonly AdminTotpTable[] = [
  "admin_identities",
  "admin_invitations",
];
/** Label used in reports for values written before key ids existed. */
export const LEGACY_KEY_LABEL = "legacy";
const KEY_ID_PATTERN = "^v1:([A-Za-z0-9_-]{1,32}):";

export async function assertTotpKeysReadable(
  database: Queryable,
  keyring: DataKeyring,
): Promise<AdminTotpKeyCounts> {
  const configured = new Set([keyring.current.id, ...keyring.previous.map((key) => key.id)]);
  const counts = {} as Record<AdminTotpTable, Record<string, number>>;
  for (const table of ADMIN_TOTP_TABLES) {
    const groups = await database.query<{ key_id: string | null; count: number }>(
      `SELECT substring(totp_secret_encrypted FROM '${KEY_ID_PATTERN}') AS key_id,
              count(*)::int AS count
         FROM ${table} WHERE totp_secret_encrypted IS NOT NULL
        GROUP BY 1 ORDER BY 1 NULLS FIRST`,
      [],
    );
    counts[table] = {};
    for (const { key_id: keyId, count } of groups.rows) {
      if (keyId !== null && !configured.has(keyId)) {
        throw new AdminTotpKeySelfTestError(
          `TOTP_KEY_SELF_TEST_FAILED: stored key id ${keyId} has no configured key`,
        );
      }
      const probe = await database.query<{ value: string }>(
        keyId === null
          ? `SELECT totp_secret_encrypted AS value FROM ${table}
              WHERE totp_secret_encrypted IS NOT NULL AND totp_secret_encrypted !~ '${KEY_ID_PATTERN}'
              LIMIT 1`
          : `SELECT totp_secret_encrypted AS value FROM ${table}
              WHERE starts_with(totp_secret_encrypted, $1) LIMIT 1`,
        keyId === null ? [] : [`v1:${keyId}:`],
      );
      const value = probe.rows[0]?.value;
      const label = keyId ?? LEGACY_KEY_LABEL;
      try {
        if (value === undefined) throw new Error("TOTP_SECRET_INVALID");
        decryptTotpSecret(value, keyring);
      } catch {
        throw new AdminTotpKeySelfTestError(
          `TOTP_KEY_SELF_TEST_FAILED: the configured key ${label} cannot read ${table}`,
        );
      }
      counts[table][label] = (counts[table][label] ?? 0) + count;
    }
  }
  return counts;
}

/** Boot assertion: the process refuses to start when the admin TOTP keyring cannot read its seeds. */
@Injectable()
export class AdminTotpKeySelfTestBootGate implements OnApplicationBootstrap {
  readonly #logger = new Logger("AdminTotpKeySelfTest");

  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async onApplicationBootstrap(): Promise<void> {
    const counts = await assertTotpKeysReadable(
      this.clients.database,
      loadApiConfig().auth.admin.totpKeyring,
    );
    this.#logger.log(
      `Admin TOTP keys readable; stored values per key id: ${JSON.stringify(counts)}`,
    );
  }
}
