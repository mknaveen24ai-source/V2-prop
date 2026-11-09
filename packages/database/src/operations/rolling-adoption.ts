import { randomUUID } from "node:crypto";
import type { Pool, QueryResultRow } from "pg";
import {
  ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
  ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
} from "@propfirm/contracts/account-lifecycle";
import { withTransaction, type DatabaseTransaction } from "../transactions/index.js";
import {
  createAccountLifecycleForActivation,
  listDueLifecycles,
  openAccountLifecycle,
  processDueLifecycle,
  readDatabaseRiskNow,
  type SweepItemResult,
} from "./account-lifecycle-authority.js";
import { assertAuthorityState } from "./authority-generation.js";
import {
  ROLLING_ADOPTION_POLICY_VERSION,
  canonicalJson,
  inPoolTransaction,
  readAccountEntries,
  sha256Hex,
  type AdoptionAccountEntry,
  type AdoptionManifest,
  type AdoptionObligationEntry,
  type Queryable,
} from "./rolling-adoption-manifest.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 (U2): the adoption runner (design 5.2, 5.3).
 *
 * One account per transaction, stable UUID order. Locks run parent first (trading_accounts, users, then the
 * legacy subscription); the new lifecycle row does not exist before the transaction creates it, so no other
 * writer can hold it. Every transaction re-derives the account under its locks and compares the result with the
 * reviewed manifest entry: any difference aborts the run with ADOPTION_MANIFEST_DRIFT and writes nothing for that
 * account. The runner is idempotent (an adoption row makes a replay a no-op) and resumable (a stop after k accounts
 * leaves whole accounts only). A FUNDED purpose or a shared row is never adopted: it is quarantined and the evidence
 * says why. Nothing here writes a value that is not derived from existing rows.
 */

export class AdoptionManifestDriftError extends Error {
  readonly code = "ADOPTION_MANIFEST_DRIFT" as const;
  constructor(readonly subject: string) {
    super(`ADOPTION_MANIFEST_DRIFT: ${subject} no longer matches the reviewed manifest`);
    this.name = "AdoptionManifestDriftError";
  }
}

export class AdoptionRefusedError extends Error {
  constructor(
    readonly code:
      | "ADOPTION_MANIFEST_SHA_MISMATCH"
      | "ADOPTION_OBLIGATION_EVIDENCE_GAP"
      | "ADOPTION_FUNDED_REFUSED"
      | "ADOPTION_ENTRY_NOT_ADOPTABLE",
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "AdoptionRefusedError";
  }
}

const q = (tx: DatabaseTransaction): Queryable => ({
  query: <Row extends QueryResultRow>(text: string, parameters: readonly unknown[] = []) =>
    tx.query<Row>(text, parameters),
});

export type AdoptAccountOutcome =
  | { readonly kind: "ADOPTED"; readonly lifecycleId: string }
  | { readonly kind: "QUARANTINED" }
  | { readonly kind: "ALREADY"; readonly disposition: "ADOPTED" | "QUARANTINED" };

interface EvidenceInput {
  readonly entry: AdoptionAccountEntry;
  readonly manifestSha256: string;
  readonly previousStatus: string;
  readonly lockReason: string | null;
  readonly ruleMode: string;
}

function adoptionEvidence(input: EvidenceInput): Record<string, unknown> {
  const { entry } = input;
  return {
    previousState: {
      status: input.previousStatus,
      lockReason: input.lockReason,
      ruleMode: input.ruleMode,
      subscription: entry.subscription
        ? {
            id: entry.subscription.id,
            paidThrough: entry.subscription.paidThroughText,
            billingState: entry.subscription.billingState,
            weeklyFee: entry.subscription.weeklyFee,
            renewalAnchor: entry.subscription.renewalAnchorText,
          }
        : null,
    },
    valueSources: {
      A: "trading_accounts.activated_at",
      L: "latest qualifying order or execution per classifyQualifyingActivity",
      paidThrough: "weekly_subscriptions.paid_through (unchanged)",
      plan: "challenges.challenge_type",
      subscriptionActivatedAt: "MIN(billing_periods.created_at) over legacy periods",
    },
    counts: entry.counts,
    evidenceGaps: entry.evidenceGaps,
    class: entry.class,
    reasons: entry.reasons,
    derived: entry.derived,
    manifestSha256: input.manifestSha256,
    policyVersion: ROLLING_ADOPTION_POLICY_VERSION,
  };
}

async function insertAdoptionRow(
  tx: DatabaseTransaction,
  row: {
    tradingAccountId: string;
    lifecycleId: string | null;
    subscriptionId: string | null;
    previousStatus: string;
    derivedActivatedAtText: string | null;
    derivedLastActivityAtText: string | null;
    disposition: "ADOPTED" | "QUARANTINED";
    reason: string | null;
    evidence: Record<string, unknown>;
  },
): Promise<void> {
  const evidence = canonicalJson(row.evidence);
  await tx.query(
    `INSERT INTO account_lifecycle_adoptions
       (trading_account_id, lifecycle_id, subscription_id, policy_version, previous_account_status,
        derived_activated_at, derived_last_qualifying_activity_at, disposition, reason, evidence, evidence_sha256)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9, $10::jsonb,
             encode(sha256(convert_to($10::jsonb::text, 'UTF8')), 'hex'))`,
    [
      row.tradingAccountId,
      row.lifecycleId,
      row.subscriptionId,
      ROLLING_ADOPTION_POLICY_VERSION,
      row.previousStatus,
      row.derivedActivatedAtText,
      row.derivedLastActivityAtText,
      row.disposition,
      row.reason,
      evidence,
    ],
  );
}

/** One account, one transaction (design 5.2). Exported for the race and idempotency suites. */
export async function adoptAccount(
  pool: Pool,
  entry: AdoptionAccountEntry,
  options: { manifestSha256: string },
): Promise<AdoptAccountOutcome> {
  if (entry.class === "EXCLUDED")
    throw new AdoptionRefusedError(
      "ADOPTION_ENTRY_NOT_ADOPTABLE",
      `${entry.tradingAccountId} is EXCLUDED and has no adoption row`,
    );
  return withTransaction(
    pool,
    async (tx) => {
      const existing = async () =>
        (
          await tx.query<{ disposition: "ADOPTED" | "QUARANTINED" } & QueryResultRow>(
            "SELECT disposition FROM account_lifecycle_adoptions WHERE trading_account_id=$1",
            [entry.tradingAccountId],
          )
        ).rows[0];
      const before = await existing();
      if (before) return { kind: "ALREADY" as const, disposition: before.disposition };
      // Parent first: trading_accounts, users, then the legacy subscription row.
      const account = (
        await tx.query<
          { status: string; lock_reason: string | null; rule_mode: string | null } & QueryResultRow
        >(
          `SELECT status, lock_reason, rule_snapshot ->> 'dailyReferenceMode' AS rule_mode
             FROM trading_accounts WHERE id=$1 FOR UPDATE`,
          [entry.tradingAccountId],
        )
      ).rows[0];
      if (!account) throw new AdoptionManifestDriftError(`account ${entry.tradingAccountId}`);
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [entry.userId]);
      if (entry.subscription)
        await tx.query("SELECT id FROM weekly_subscriptions WHERE id=$1 FOR UPDATE", [
          entry.subscription.id,
        ]);
      const raced = await existing();
      if (raced) return { kind: "ALREADY" as const, disposition: raced.disposition };
      await assertAuthorityState(tx, "FROZEN");
      const fresh = (await readAccountEntries(q(tx), { accountIds: [entry.tradingAccountId] }))[0];
      if (!fresh || canonicalJson(fresh) !== canonicalJson(entry))
        throw new AdoptionManifestDriftError(`account ${entry.tradingAccountId}`);
      const evidence = adoptionEvidence({
        entry,
        manifestSha256: options.manifestSha256,
        previousStatus: account.status,
        lockReason: account.lock_reason,
        ruleMode: account.rule_mode ?? "EOD_CLOSED_BALANCE",
      });

      if (entry.class !== "ADOPT_OPEN") {
        if (entry.quarantineReason === null)
          throw new AdoptionRefusedError(
            "ADOPTION_ENTRY_NOT_ADOPTABLE",
            "a quarantine entry carries its reason",
          );
        await insertAdoptionRow(tx, {
          tradingAccountId: entry.tradingAccountId,
          lifecycleId: null,
          subscriptionId: entry.subscription?.id ?? null,
          previousStatus: account.status,
          derivedActivatedAtText: null,
          derivedLastActivityAtText: null,
          disposition: "QUARANTINED",
          reason: entry.quarantineReason,
          evidence,
        });
        return { kind: "QUARANTINED" as const };
      }

      // ADOPT_OPEN: only a CHALLENGE account with a non-shared legacy evaluation row can get here.
      const activatedAt = entry.derived.activatedAtText;
      const subscriptionActivatedAt = entry.derived.subscriptionActivatedAtText;
      if (
        entry.purpose !== "CHALLENGE" ||
        entry.challengeId === null ||
        entry.plan === null ||
        entry.subscription === null ||
        entry.subscription.shared ||
        activatedAt === null ||
        subscriptionActivatedAt === null
      )
        throw new AdoptionRefusedError(
          "ADOPTION_FUNDED_REFUSED",
          `${entry.tradingAccountId} is not an adoptable non-shared evaluation account`,
        );
      const lifecycle = await createAccountLifecycleForActivation(tx, {
        scope: "EVALUATION",
        challengeId: entry.challengeId,
        tradingAccountId: entry.tradingAccountId,
      });
      const last = entry.derived.lastActivity;
      await insertAdoptionRow(tx, {
        tradingAccountId: entry.tradingAccountId,
        lifecycleId: lifecycle.id,
        subscriptionId: entry.subscription.id,
        previousStatus: account.status,
        derivedActivatedAtText: activatedAt,
        derivedLastActivityAtText: last?.atText ?? null,
        disposition: "ADOPTED",
        reason: null,
        evidence,
      });
      const opened = await openAccountLifecycle(tx, lifecycle, { activatedAtText: activatedAt });
      let version = opened.version;
      if (last) {
        const event = (
          await tx.query<{ id: string; effective_at: string } & QueryResultRow>(
            `INSERT INTO account_activity_events
               (id, lifecycle_id, trading_account_id, source_type, source_id, event_kind, actor_class,
                reason_code, source_version)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::bigint)
             RETURNING id::text, to_char(effective_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_at`,
            [
              randomUUID(),
              lifecycle.id,
              entry.tradingAccountId,
              last.sourceType,
              last.sourceId,
              last.eventKind,
              last.actorClass,
              last.reasonCode,
              last.sourceVersion,
            ],
          )
        ).rows[0];
        if (!event || event.effective_at !== last.atText)
          throw new AdoptionManifestDriftError(`activity event of ${entry.tradingAccountId}`);
        const advanced = (
          await tx.query<{ version: string } & QueryResultRow>(
            `UPDATE account_lifecycles
                SET last_qualifying_activity_event_id=$2, last_qualifying_activity_at=$3::timestamptz,
                    inactivity_deadline_at=$3::timestamptz + interval '240 hours', version=version+1
              WHERE id=$1 AND state='OPEN' AND version=$4::bigint
              RETURNING version::text AS version`,
            [lifecycle.id, event.id, event.effective_at, version.toString()],
          )
        ).rows[0];
        if (!advanced)
          throw new AdoptionManifestDriftError(`lifecycle of ${entry.tradingAccountId}`);
        version = BigInt(advanced.version);
      }
      const upgraded = await tx.query(
        `UPDATE weekly_subscriptions
            SET scope='EVALUATION', plan=$2, activated_at=$3::timestamptz,
                updated_at=public.prop_venturas_risk_now(), version=version+1
          WHERE id=$1 AND scope IS NULL AND funded_account_id IS NULL`,
        [entry.subscription.id, entry.plan, subscriptionActivatedAt],
      );
      if (upgraded.rowCount !== 1)
        throw new AdoptionManifestDriftError(`subscription ${entry.subscription.id}`);
      const now = await readDatabaseRiskNow(tx);
      await tx.query(
        `INSERT INTO outbox_messages
           (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at, attempt_count)
         VALUES ($1, 'AccountLifecycleAdopted', $2, $3, $4::jsonb, $5::timestamptz, $5::timestamptz, 0)`,
        [
          randomUUID(),
          ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
          lifecycle.id,
          JSON.stringify({
            eventType: "AccountLifecycleAdopted",
            schemaVersion: ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
            operationId: lifecycle.id,
            aggregateId: lifecycle.id,
            aggregateVersion: version.toString(),
            correlationId: `adoption:${entry.tradingAccountId}`,
            occurredAt: now.text,
            tradingAccountId: entry.tradingAccountId,
            subscriptionId: entry.subscription.id,
            policyVersion: ROLLING_ADOPTION_POLICY_VERSION,
          }),
          now.text,
        ],
      );
      return { kind: "ADOPTED" as const, lifecycleId: lifecycle.id };
    },
    { lockTimeoutMilliseconds: 10_000, statementTimeoutMilliseconds: 60_000 },
  );
}

/** One disposition row for one legacy obligation (design 5.3). Idempotent on the obligation id. */
export async function writeLegacyDisposition(
  pool: Pool,
  entry: AdoptionObligationEntry,
  options: { manifestSha256: string },
): Promise<"WRITTEN" | "ALREADY"> {
  if (entry.disposition === null)
    throw new AdoptionRefusedError(
      "ADOPTION_OBLIGATION_EVIDENCE_GAP",
      `obligation ${entry.obligationId} has an issued invoice without payment evidence`,
    );
  const disposition = entry.disposition;
  return withTransaction(
    pool,
    async (tx) => {
      await tx.query("SELECT id FROM weekly_subscriptions WHERE id=$1 FOR UPDATE", [
        entry.subscriptionId,
      ]);
      const row = (
        await tx.query<{ state: string; amount: string } & QueryResultRow>(
          `SELECT state, amount::text AS amount FROM billing_obligations
            WHERE id=$1 AND subscription_id=$2 AND purchased_weeks IS NULL FOR UPDATE`,
          [entry.obligationId, entry.subscriptionId],
        )
      ).rows[0];
      if (!row || row.state !== entry.state || row.amount !== entry.amount)
        throw new AdoptionManifestDriftError(`obligation ${entry.obligationId}`);
      const evidence = canonicalJson({
        obligationId: entry.obligationId,
        subscriptionId: entry.subscriptionId,
        state: entry.state,
        amount: entry.amount,
        invoiceId: entry.invoiceId,
        manifestSha256: options.manifestSha256,
        policyVersion: ROLLING_ADOPTION_POLICY_VERSION,
      });
      const inserted = await tx.query(
        `INSERT INTO legacy_billing_dispositions
           (obligation_id, subscription_id, disposition, bound_amount, invoice_id, evidence, evidence_sha256)
         VALUES ($1, $2, $3, $4::numeric, $5, $6::jsonb, encode(sha256(convert_to($6::jsonb::text, 'UTF8')), 'hex'))
         ON CONFLICT (obligation_id) DO NOTHING`,
        [
          entry.obligationId,
          entry.subscriptionId,
          disposition,
          disposition === "ISSUED_UNPAID_RETAIN_IF_PAID" ? entry.amount : null,
          entry.invoiceId,
          evidence,
        ],
      );
      return inserted.rowCount === 1 ? ("WRITTEN" as const) : ("ALREADY" as const);
    },
    { lockTimeoutMilliseconds: 10_000, statementTimeoutMilliseconds: 60_000 },
  );
}

export interface DueSweepResult {
  readonly processed: number;
  readonly results: Readonly<Partial<Record<SweepItemResult, number>>>;
}

/**
 * Runs the existing sweep until nothing new is due. `listDueLifecycles` keeps listing an expired lifecycle whose
 * SUBSCRIPTION_EXPIRY hold already exists, so termination is by lifecycle: each lifecycle is processed at most
 * twice (materialize, then confirm) and the loop ends when a round finds no lifecycle it may still process.
 */
export async function sweepDueAdoptedLifecycles(pool: Pool): Promise<DueSweepResult> {
  const attempts = new Map<string, number>();
  const results: Partial<Record<SweepItemResult, number>> = {};
  let processed = 0;
  for (;;) {
    const due = (await listDueLifecycles(pool, 1000)).filter(
      (candidate) => (attempts.get(candidate.lifecycleId) ?? 0) < 2,
    );
    if (due.length === 0) break;
    for (const candidate of due) {
      attempts.set(candidate.lifecycleId, (attempts.get(candidate.lifecycleId) ?? 0) + 1);
      const outcome = await processDueLifecycle(pool, candidate.lifecycleId);
      results[outcome.result] = (results[outcome.result] ?? 0) + 1;
      processed += 1;
    }
  }
  return { processed, results };
}

export interface ApplyAdoptionOptions {
  readonly expectedSha: string;
  /** Stops after this many NEW account transactions (crash/resume rehearsals); the run is then incomplete. */
  readonly stopAfterAccounts?: number;
}

export interface ApplyAdoptionResult {
  readonly manifestSha256: string;
  readonly complete: boolean;
  readonly adopted: readonly string[];
  readonly quarantined: readonly string[];
  readonly already: readonly string[];
  readonly dispositionsWritten: number;
  readonly sweep: DueSweepResult | null;
}

/** Adoption (design 5.2): dispositions first, then every non-excluded account, then the due sweep. */
export async function applyAdoption(
  pool: Pool,
  adoption: AdoptionManifest,
  options: ApplyAdoptionOptions,
): Promise<ApplyAdoptionResult> {
  const { manifest, manifestSha256 } = adoption;
  if (
    manifestSha256 !== options.expectedSha ||
    sha256Hex(canonicalJson(manifest)) !== manifestSha256
  )
    throw new AdoptionRefusedError(
      "ADOPTION_MANIFEST_SHA_MISMATCH",
      "the manifest does not hash to the reviewed sha256",
    );
  await withTransaction(pool, (tx) => assertAuthorityState(tx, "FROZEN"));
  const gap = manifest.obligations.find((entry) => entry.disposition === null);
  if (gap)
    throw new AdoptionRefusedError(
      "ADOPTION_OBLIGATION_EVIDENCE_GAP",
      `obligation ${gap.obligationId} has an issued invoice without payment evidence`,
    );

  let dispositionsWritten = 0;
  for (const obligation of manifest.obligations) {
    if ((await writeLegacyDisposition(pool, obligation, { manifestSha256 })) === "WRITTEN")
      dispositionsWritten += 1;
  }

  const adopted: string[] = [];
  const quarantined: string[] = [];
  const already: string[] = [];
  let started = 0;
  let stopped = false;
  const entries = manifest.accounts
    .filter((entry) => entry.class !== "EXCLUDED")
    .sort((left, right) => (left.tradingAccountId < right.tradingAccountId ? -1 : 1));
  for (const entry of entries) {
    if (options.stopAfterAccounts !== undefined && started >= options.stopAfterAccounts) {
      // Only whole new accounts count toward the stop; already-finished accounts stay cheap no-ops.
      const done = await inPoolTransaction(pool, { readOnly: true }, async (reader) =>
        Number(
          (
            await reader.query<{ n: number } & QueryResultRow>(
              "SELECT count(*)::int AS n FROM account_lifecycle_adoptions WHERE trading_account_id=$1",
              [entry.tradingAccountId],
            )
          ).rows[0]?.n ?? 0,
        ),
      );
      if (done === 0) {
        stopped = true;
        continue;
      }
    }
    const outcome = await adoptAccount(pool, entry, { manifestSha256 });
    if (outcome.kind === "ADOPTED") {
      adopted.push(entry.tradingAccountId);
      started += 1;
    } else if (outcome.kind === "QUARANTINED") {
      quarantined.push(entry.tradingAccountId);
      started += 1;
    } else already.push(entry.tradingAccountId);
  }
  const sweep = stopped ? null : await sweepDueAdoptedLifecycles(pool);
  return {
    manifestSha256,
    complete: !stopped,
    adopted,
    quarantined,
    already,
    dispositionsWritten,
    sweep,
  };
}
