import { Inject, Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { loadApiConfig, type DataKeyring } from "@propfirm/config/server";
import type { QueryResultRow } from "@propfirm/database";
import { RuntimeClients } from "../infrastructure/runtime-clients.js";
import { FieldCipher } from "./field-encryption.js";

/**
 * DB-02 (design 5.2): a configured KYC key with the right id but the wrong material would read
 * nothing and, worse, write new values under the same id with another key. Before serving, the API
 * decrypts one stored value that claims the current key id from each KYC-keyring table; a failure
 * refuses start. Empty tables (or only values under older ids) pass. The error names the table only,
 * never a value.
 */
export class DataKeySelfTestError extends Error {
  override readonly name = "DataKeySelfTestError";
  readonly code = "DATA_KEY_SELF_TEST_FAILED";

  constructor(readonly source: "kyc_submissions" | "trader_profiles") {
    super(`DATA_KEY_SELF_TEST_FAILED: the configured KYC key cannot read ${source}`);
  }
}

interface Queryable {
  query<Row extends QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ rows: Row[] }>;
}

const PROBES = [
  [
    "kyc_submissions",
    "SELECT first_name_encrypted AS value FROM kyc_submissions WHERE starts_with(first_name_encrypted, $1) LIMIT 1",
  ],
  [
    "trader_profiles",
    "SELECT first_name_encrypted AS value FROM trader_profiles WHERE starts_with(first_name_encrypted, $1) LIMIT 1",
  ],
] as const;

export async function assertDataKeysReadable(
  database: Queryable,
  keyring: DataKeyring,
): Promise<{ kycSubmissionChecked: boolean; traderProfileChecked: boolean }> {
  const cipher = new FieldCipher(keyring, "base64");
  const prefix = `v1:${keyring.current.id}:`;
  const checked: Record<(typeof PROBES)[number][0], boolean> = {
    kyc_submissions: false,
    trader_profiles: false,
  };
  for (const [source, sql] of PROBES) {
    const value = (await database.query<{ value: string }>(sql, [prefix])).rows[0]?.value;
    if (value === undefined) continue;
    try {
      cipher.decrypt(value);
    } catch {
      throw new DataKeySelfTestError(source);
    }
    checked[source] = true;
  }
  return {
    kycSubmissionChecked: checked.kyc_submissions,
    traderProfileChecked: checked.trader_profiles,
  };
}

/** Boot assertion: the process refuses to start when the configured KYC key cannot read its data. */
@Injectable()
export class DataKeySelfTestBootGate implements OnApplicationBootstrap {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async onApplicationBootstrap(): Promise<void> {
    await assertDataKeysReadable(this.clients.database, loadApiConfig().dataProtection.kyc.keyring);
  }
}
