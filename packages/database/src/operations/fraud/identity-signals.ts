import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import type { IdentitySignalType } from "./constants.js";
import type { FraudExecutor } from "./executor.js";
import {
  identitySignalHash,
  normalizeDeviceId,
  normalizeEmailForLinkage,
  normalizeIp,
} from "./normalize.js";

/** One observation of a linkage signal, before blind indexing. `canonicalValue` is already
 * normalised (see `normalize.ts`) and exists only in memory. */
export interface IdentitySignalInput {
  readonly userId: string;
  readonly type: IdentitySignalType;
  readonly canonicalValue: string;
  /** Where it was observed, e.g. `kyc_submission`. Kept for the first observation only. */
  readonly source: string;
  readonly observedAt: Date;
}

export interface IdentitySignalScope {
  /** Only rows created or active at/after this instant; null scans everything. */
  readonly since: Date | null;
  /** Restrict to one user (the synchronous pre-approval scan). */
  readonly userId?: string | undefined;
}

const BATCH = 1_000;

/** Idempotent: re-observing a signal only extends `last_seen_at`. Returns rows written. */
export async function upsertIdentitySignals(
  executor: FraudExecutor,
  hmacKey: Uint8Array,
  inputs: readonly IdentitySignalInput[],
): Promise<number> {
  const merged = new Map<
    string,
    { userId: string; type: string; hash: string; source: string; first: Date; last: Date }
  >();
  for (const input of inputs) {
    const hash = identitySignalHash(hmacKey, input.type, input.canonicalValue);
    const key = `${input.userId}|${input.type}|${hash}`;
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, {
        userId: input.userId,
        type: input.type,
        hash,
        source: input.source,
        first: input.observedAt,
        last: input.observedAt,
      });
    } else {
      if (input.observedAt < existing.first) existing.first = input.observedAt;
      if (input.observedAt > existing.last) existing.last = input.observedAt;
    }
  }
  const rows = [...merged.values()];
  for (let offset = 0; offset < rows.length; offset += BATCH) {
    const chunk = rows.slice(offset, offset + BATCH);
    await executor.query(
      `INSERT INTO identity_signals(id,user_id,signal_type,signal_hash,source,first_seen_at,last_seen_at)
       SELECT * FROM unnest($1::uuid[],$2::uuid[],$3::text[],$4::text[],$5::text[],$6::timestamptz[],$7::timestamptz[])
       ON CONFLICT (user_id,signal_type,signal_hash) DO UPDATE
         SET first_seen_at=LEAST(identity_signals.first_seen_at,EXCLUDED.first_seen_at),
             last_seen_at=GREATEST(identity_signals.last_seen_at,EXCLUDED.last_seen_at)`,
      [
        chunk.map(() => randomUUID()),
        chunk.map((row) => row.userId),
        chunk.map((row) => row.type),
        chunk.map((row) => row.hash),
        chunk.map((row) => row.source),
        chunk.map((row) => row.first),
        chunk.map((row) => row.last),
      ],
    );
  }
  return rows.length;
}

/** Keyset-paged reader so a first full scan never loads a whole table. */
async function forEachPage<Row extends QueryResultRow>(
  executor: FraudExecutor,
  sql: string,
  parameters: readonly unknown[],
  keyOf: (row: Row) => string,
  handle: (rows: readonly Row[]) => Promise<void>,
  pageSize = 5_000,
): Promise<void> {
  let after: string | null = null;
  for (;;) {
    const page: { readonly rows: Row[] } = await executor.query<Row>(sql, [
      ...parameters,
      after,
      pageSize,
    ]);
    if (page.rows.length === 0) return;
    await handle(page.rows);
    if (page.rows.length < pageSize) return;
    after = keyOf(page.rows[page.rows.length - 1]!);
  }
}

/** Observations processed per signal type (not rows changed). */
export interface PlainSyncResult {
  readonly email: number;
  readonly device: number;
  readonly ip: number;
}

/**
 * Signals that need no decryption: normalised email, device id and IP prefix.
 *
 * Devices and IPs are read from `trader_sessions` (written at login) and from successful TRADER
 * `security_events`. Only successful events count: a failed login says nothing about the
 * account holder's own network.
 */
export async function syncPlainIdentitySignals(
  executor: FraudExecutor,
  hmacKey: Uint8Array,
  scope: IdentitySignalScope,
): Promise<PlainSyncResult> {
  const userId = scope.userId ?? null;
  let email = 0;
  let device = 0;
  let ip = 0;

  await forEachPage<{ id: string; email_normalized: string; created_at: Date }>(
    executor,
    `SELECT id::text,email_normalized,created_at FROM users
      WHERE ($1::timestamptz IS NULL OR created_at>=$1) AND ($2::uuid IS NULL OR id=$2)
        AND ($3::uuid IS NULL OR id>$3::uuid) ORDER BY id LIMIT $4`,
    [scope.since, userId],
    (row) => row.id,
    async (rows) => {
      const inputs: IdentitySignalInput[] = [];
      for (const row of rows) {
        const canonical = normalizeEmailForLinkage(row.email_normalized);
        if (canonical !== null)
          inputs.push({
            userId: row.id,
            type: "EMAIL",
            canonicalValue: canonical,
            source: "user_email",
            observedAt: row.created_at,
          });
      }
      await upsertIdentitySignals(executor, hmacKey, inputs);
      email += inputs.length;
    },
  );

  const observe = (
    inputs: IdentitySignalInput[],
    user: string,
    source: string,
    observedAt: Date,
    deviceId: string | null,
    addresses: readonly (string | null)[],
  ) => {
    const canonicalDevice = deviceId === null ? null : normalizeDeviceId(deviceId);
    if (canonicalDevice !== null)
      inputs.push({
        userId: user,
        type: "DEVICE",
        canonicalValue: canonicalDevice,
        source,
        observedAt,
      });
    for (const address of addresses) {
      const canonicalIp = address === null ? null : normalizeIp(address);
      if (canonicalIp !== null)
        inputs.push({ userId: user, type: "IP", canonicalValue: canonicalIp, source, observedAt });
    }
  };

  await forEachPage<{
    id: string;
    user_id: string;
    device_id: string | null;
    created_ip: string | null;
    last_ip: string | null;
    last_active_at: Date;
  }>(
    executor,
    `SELECT id::text,user_id::text,device_id,host(created_ip) AS created_ip,host(last_ip) AS last_ip,
            last_active_at
       FROM trader_sessions
      WHERE ($1::timestamptz IS NULL OR last_active_at>=$1) AND ($2::uuid IS NULL OR user_id=$2)
        AND (device_id IS NOT NULL OR created_ip IS NOT NULL OR last_ip IS NOT NULL)
        AND ($3::uuid IS NULL OR id>$3::uuid) ORDER BY id LIMIT $4`,
    [scope.since, userId],
    (row) => row.id,
    async (rows) => {
      const inputs: IdentitySignalInput[] = [];
      for (const row of rows)
        observe(inputs, row.user_id, "trader_session", row.last_active_at, row.device_id, [
          row.created_ip,
          row.last_ip,
        ]);
      await upsertIdentitySignals(executor, hmacKey, inputs);
      device += inputs.filter((input) => input.type === "DEVICE").length;
      ip += inputs.filter((input) => input.type === "IP").length;
    },
  );

  await forEachPage<{
    id: string;
    user_id: string;
    device_id: string | null;
    ip: string | null;
    created_at: Date;
  }>(
    executor,
    `SELECT id::text,principal_id::text AS user_id,device_id,host(ip) AS ip,created_at
       FROM security_events
      WHERE principal_type='TRADER' AND principal_id IS NOT NULL AND success IS TRUE
        AND (ip IS NOT NULL OR device_id IS NOT NULL)
        AND ($1::timestamptz IS NULL OR created_at>=$1) AND ($2::uuid IS NULL OR principal_id=$2)
        AND ($3::uuid IS NULL OR id>$3::uuid) ORDER BY id LIMIT $4`,
    [scope.since, userId],
    (row) => row.id,
    async (rows) => {
      const inputs: IdentitySignalInput[] = [];
      for (const row of rows)
        observe(inputs, row.user_id, "security_event", row.created_at, row.device_id, [row.ip]);
      await upsertIdentitySignals(executor, hmacKey, inputs);
      device += inputs.filter((input) => input.type === "DEVICE").length;
      ip += inputs.filter((input) => input.type === "IP").length;
    },
  );
  return Object.freeze({ email, device, ip });
}
