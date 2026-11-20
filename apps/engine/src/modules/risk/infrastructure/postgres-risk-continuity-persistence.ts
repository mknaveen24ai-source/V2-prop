import {
  RISK_CONTINUITY_CLOCK_MARGIN_SECONDS,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type {
  RiskContinuityOpening,
  RiskContinuityPersistencePort,
} from "../application/risk-continuity-service.js";
import {
  ENGINE_TENURE_FENCE_LOCK,
  isEngineTenureFenced,
} from "../../runtime/infrastructure/postgres-engine-tenure-fence.js";

/** Serializes continuity mutations independently of the session ownership lock, so a stale
 * owner and its successor can never interleave a containment with a checkpoint or close. */
const CONTINUITY_LOCK = "prop-venturas-engine-risk-continuity";
const HOLD_BATCH = 500;

interface EpochRow extends QueryResultRow {
  readonly id: string;
  readonly engine_instance_id: string;
  readonly status: "OPEN" | "CLOSED_CLEAN" | "UNCLEAN_RECONCILED";
  readonly evidence_complete_through: Date;
  readonly opened_at: Date;
}

interface MemberRow extends QueryResultRow {
  readonly id: string;
  readonly open_exposure: boolean;
  readonly closed_in_interval: boolean;
  readonly active_orders: boolean;
  readonly order_activity: boolean;
  readonly account_changed: boolean;
  readonly balance_changed: boolean;
}

/** Conservative reconstructable superset of accounts whose risk could have been observed in the
 * unproven interval [since, now): exposure open now, exposure that ended inside it, executable or
 * in-flight orders, and any account or balance write inside it. Every timestamp gets the clock
 * margin. Membership comes from the same rows the exposure transitions write in their own
 * transactions, so no separate membership record can be lost between them. Terminal accounts
 * cannot receive a favorable transition and are excluded. */
const UNCLEAN_MEMBERS = `
  SELECT a.id,
    EXISTS (SELECT 1 FROM positions p WHERE p.trading_account_id=a.id AND p.status<>'CLOSED') AS open_exposure,
    EXISTS (SELECT 1 FROM positions p WHERE p.trading_account_id=a.id AND p.closed_at >= $1) AS closed_in_interval,
    EXISTS (SELECT 1 FROM orders o WHERE o.trading_account_id=a.id
             AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS active_orders,
    EXISTS (SELECT 1 FROM orders o WHERE o.trading_account_id=a.id
             AND GREATEST(o.created_at,o.activated_at,o.triggered_at,o.filled_at,o.cancelled_at,
                          o.rejected_at) >= $1) AS order_activity,
    a.updated_at >= $1 AS account_changed,
    EXISTS (SELECT 1 FROM balance_mutations b WHERE b.trading_account_id=a.id
             AND b.source_type<>'INITIAL_ACCOUNT' AND b.recorded_at >= $1) AS balance_changed
    FROM trading_accounts a
   WHERE a.status IN ('PENDING','ACTIVE','LOCKED','BREACH_PROCESSING') AND a.id > $2`;

/** With no predecessor at all, nothing bounds when the pre-continuity Engine last lost
 * evidence: every non-terminal account that ever had exposure is held. */
const BOOTSTRAP_MEMBERS = `
  SELECT a.id,
    EXISTS (SELECT 1 FROM positions p WHERE p.trading_account_id=a.id AND p.status<>'CLOSED') AS open_exposure,
    EXISTS (SELECT 1 FROM positions p WHERE p.trading_account_id=a.id AND p.status='CLOSED') AS closed_in_interval,
    EXISTS (SELECT 1 FROM orders o WHERE o.trading_account_id=a.id
             AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS active_orders,
    EXISTS (SELECT 1 FROM orders o WHERE o.trading_account_id=a.id) AS order_activity,
    false AS account_changed,
    false AS balance_changed
    FROM trading_accounts a
   WHERE a.status IN ('PENDING','ACTIVE','LOCKED','BREACH_PROCESSING') AND a.id > $2
     AND ($1::timestamptz IS NULL OR $1::timestamptz IS NOT NULL)
     AND (EXISTS (SELECT 1 FROM positions p WHERE p.trading_account_id=a.id)
       OR EXISTS (SELECT 1 FROM orders o WHERE o.trading_account_id=a.id))`;

export class PostgresRiskContinuityPersistence implements RiskContinuityPersistencePort {
  constructor(private readonly database: DatabaseClient) {}

  open(epochId: string, engineInstanceId: string): Promise<RiskContinuityOpening> {
    return withTransaction(this.database.pool, async (transaction) => {
      // ENG-FENCE, taken first (fence, then continuity, then accounts, as in every path): waits
      // for every Engine write already inside a transaction, so each one either commits before
      // this tenure opens and hydrates, or starts later and is refused.
      await transaction.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        ENGINE_TENURE_FENCE_LOCK,
      ]);
      await transaction.query("SELECT pg_advisory_xact_lock(hashtext($1))", [CONTINUITY_LOCK]);
      const now = (
        await transaction.query<{ now: Date } & QueryResultRow>(
          "SELECT public.prop_venturas_risk_now() AS now",
          [],
        )
      ).rows[0]!.now;
      const open = await transaction.query<EpochRow>(
        `SELECT id,engine_instance_id,status,evidence_complete_through,opened_at
           FROM engine_risk_continuity_epochs WHERE status='OPEN' FOR UPDATE`,
        [],
      );
      const predecessor = open.rows[0];
      if (predecessor !== undefined) {
        // Never inferred clean: not from a heartbeat expiry, nor from holding ownership now.
        const since = new Date(
          predecessor.evidence_complete_through.getTime() -
            RISK_CONTINUITY_CLOCK_MARGIN_SECONDS * 1000,
        );
        const held = await this.#hold(transaction, {
          membership: UNCLEAN_MEMBERS,
          since,
          epochId: predecessor.id,
          affectedFrom: predecessor.evidence_complete_through,
          affectedUntil: now,
          evidence: {
            kind: "RISK_INTERVAL_UNCERTAIN",
            policy: "CTO-PV1-004_ZERO_GRACE",
            uncertainEpochId: predecessor.id,
            uncertainEngineInstanceId: predecessor.engine_instance_id,
            evidenceCompleteThrough: predecessor.evidence_complete_through.toISOString(),
            containedBy: epochId,
            containedAt: now.toISOString(),
            clockMarginSeconds: RISK_CONTINUITY_CLOCK_MARGIN_SECONDS,
          },
        });
        await transaction.query(
          `UPDATE engine_risk_continuity_epochs
              SET status='UNCLEAN_RECONCILED',reconciled_by_epoch_id=$2,reconciled_at=$3,
                  uncertain_from=evidence_complete_through,uncertain_until=$3,
                  containment_scope='EXPOSED_ACCOUNTS',held_account_count=$4,version=version+1
            WHERE id=$1 AND status='OPEN'`,
          [predecessor.id, epochId, now, held],
        );
        await this.#insertEpoch(
          transaction,
          epochId,
          engineInstanceId,
          predecessor.id,
          "UNCLEAN",
          now,
          null,
        );
        return Object.freeze({
          epochId,
          predecessorEpochId: predecessor.id,
          predecessorState: "UNCLEAN" as const,
          heldAccounts: held,
        });
      }
      // History is one chain: each tenure names its predecessor (unique). The newest tenure is
      // the single one no successor names, independent of clock order.
      const tails = (
        await transaction.query<EpochRow>(
          `SELECT e.id,e.engine_instance_id,e.status,e.evidence_complete_through,e.opened_at
             FROM engine_risk_continuity_epochs e
            WHERE NOT EXISTS (SELECT 1 FROM engine_risk_continuity_epochs s
                               WHERE s.predecessor_epoch_id=e.id)
            LIMIT 2`,
          [],
        )
      ).rows;
      const latest = tails[0];
      if (latest !== undefined) {
        // The newest tenure always ends clean or is contained by a newer one; anything else
        // means the history cannot be trusted and startup fails closed.
        if (tails.length !== 1 || latest.status !== "CLOSED_CLEAN")
          throw new Error("ENGINE_RISK_CONTINUITY_HISTORY_INCONSISTENT");
        await this.#insertEpoch(
          transaction,
          epochId,
          engineInstanceId,
          latest.id,
          "CLEAN",
          now,
          null,
        );
        return Object.freeze({
          epochId,
          predecessorEpochId: latest.id,
          predecessorState: "CLEAN" as const,
          heldAccounts: 0,
        });
      }
      const members = await this.#members(transaction, BOOTSTRAP_MEMBERS, null);
      await this.#insertEpoch(
        transaction,
        epochId,
        engineInstanceId,
        null,
        "NONE_BOOTSTRAP",
        now,
        members.length,
      );
      const held = await this.#insertHolds(transaction, members, {
        epochId,
        affectedFrom: "-infinity",
        affectedUntil: now,
        evidence: {
          kind: "RISK_INTERVAL_UNCERTAIN",
          policy: "CTO-PV1-004_ZERO_GRACE",
          bootstrap: true,
          reason: "NO_PRIOR_CONTINUITY_EPOCH",
          containedBy: epochId,
          containedAt: now.toISOString(),
        },
      });
      return Object.freeze({
        epochId,
        predecessorEpochId: null,
        predecessorState: "NONE_BOOTSTRAP" as const,
        heldAccounts: held,
      });
    });
  }

  checkpoint(epochId: string, lagMilliseconds: number): Promise<boolean> {
    return this.#advance(epochId, lagMilliseconds, null);
  }

  closeClean(
    epochId: string,
    lagMilliseconds: number,
    proof: Readonly<Record<string, string | number>>,
  ): Promise<boolean> {
    return this.#advance(epochId, lagMilliseconds, proof);
  }

  async #advance(
    epochId: string,
    lagMilliseconds: number,
    proof: Readonly<Record<string, string | number>> | null,
  ): Promise<boolean> {
    if (!Number.isFinite(lagMilliseconds) || lagMilliseconds < 0)
      throw new RangeError("Continuity lag must be a non-negative number of milliseconds");
    // The tenure fence refuses this transaction exactly when the epoch is no longer OPEN, which
    // is the superseded answer (false), so the service still reports lost authority.
    return this.#advanceTransaction(epochId, lagMilliseconds, proof).catch((error: unknown) => {
      if (isEngineTenureFenced(error)) return false;
      throw error;
    });
  }

  #advanceTransaction(
    epochId: string,
    lagMilliseconds: number,
    proof: Readonly<Record<string, string | number>> | null,
  ): Promise<boolean> {
    return withTransaction(this.database.pool, async (transaction) => {
      await transaction.query("SELECT pg_advisory_xact_lock(hashtext($1))", [CONTINUITY_LOCK]);
      const updated = await transaction.query(
        `WITH at AS (SELECT public.prop_venturas_risk_now() AS now)
         UPDATE engine_risk_continuity_epochs epoch
            SET evidence_complete_through=GREATEST(epoch.evidence_complete_through,
                  at.now - make_interval(secs => $2::double precision / 1000)),
                checkpointed_at=at.now,
                status=CASE WHEN $3::jsonb IS NULL THEN 'OPEN' ELSE 'CLOSED_CLEAN' END,
                closed_at=CASE WHEN $3::jsonb IS NULL THEN NULL ELSE at.now END,
                clean_close_proof=$3::jsonb,
                version=epoch.version+1
           FROM at
          WHERE epoch.id=$1 AND epoch.status='OPEN'`,
        [epochId, lagMilliseconds, proof === null ? null : JSON.stringify(proof)],
      );
      return updated.rowCount === 1;
    });
  }

  async #insertEpoch(
    transaction: DatabaseTransaction,
    epochId: string,
    engineInstanceId: string,
    predecessorId: string | null,
    predecessorState: RiskContinuityOpening["predecessorState"],
    now: Date,
    bootstrapHeld: number | null,
  ): Promise<void> {
    await transaction.query(
      `INSERT INTO engine_risk_continuity_epochs
         (id,engine_instance_id,status,predecessor_epoch_id,predecessor_state,opened_at,
          evidence_complete_through,checkpointed_at,bootstrap_held_account_count)
       VALUES ($1,$2,'OPEN',$3,$4,$5,$5,$5,$6)`,
      [epochId, engineInstanceId, predecessorId, predecessorState, now, bootstrapHeld],
    );
  }

  async #hold(
    transaction: DatabaseTransaction,
    input: {
      readonly membership: string;
      readonly since: Date;
      readonly epochId: string;
      readonly affectedFrom: Date;
      readonly affectedUntil: Date;
      readonly evidence: Readonly<Record<string, unknown>>;
    },
  ): Promise<number> {
    const members = await this.#members(transaction, input.membership, input.since);
    return this.#insertHolds(transaction, members, input);
  }

  async #members(
    transaction: DatabaseTransaction,
    membership: string,
    since: Date | null,
  ): Promise<MemberRow[]> {
    const members: MemberRow[] = [];
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      const page = await transaction.query<MemberRow>(
        `SELECT * FROM (${membership}) m
          WHERE m.open_exposure OR m.closed_in_interval OR m.active_orders OR m.order_activity
             OR m.account_changed OR m.balance_changed
          ORDER BY m.id LIMIT ${HOLD_BATCH}`,
        [since, after],
      );
      members.push(...page.rows);
      if (page.rows.length < HOLD_BATCH) return members;
      after = page.rows[page.rows.length - 1]!.id;
    }
  }

  /** Accounts locked in id order FOR SHARE (the hold-creation lock every favorable gate's
   * stronger lock excludes), then one immutable hold each. Idempotent per (epoch, account). */
  async #insertHolds(
    transaction: DatabaseTransaction,
    members: readonly MemberRow[],
    input: {
      readonly epochId: string;
      readonly affectedFrom: Date | "-infinity";
      readonly affectedUntil: Date;
      readonly evidence: Readonly<Record<string, unknown>>;
    },
  ): Promise<number> {
    for (let index = 0; index < members.length; index += HOLD_BATCH) {
      const batch = members.slice(index, index + HOLD_BATCH);
      const ids = batch.map((member) => member.id);
      await transaction.query(
        "SELECT id FROM trading_accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE",
        [ids],
      );
      await transaction.query(
        `WITH member AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS m(id uuid, open_exposure boolean,
             closed_in_interval boolean, active_orders boolean, order_activity boolean,
             account_changed boolean, balance_changed boolean)),
         evidence AS (
           SELECT a.id,a.status,a.version,
                  $2::jsonb || jsonb_build_object('tradingAccountId',a.id,
                    'accountVersion',a.version::text,'accountStatus',a.status,
                    'membership',jsonb_build_object('openExposure',m.open_exposure,
                      'closedInInterval',m.closed_in_interval,'activeOrders',m.active_orders,
                      'orderActivity',m.order_activity,'accountChanged',m.account_changed,
                      'balanceChanged',m.balance_changed)) AS document
             FROM member m JOIN trading_accounts a ON a.id=m.id)
         INSERT INTO account_risk_holds
           (id,trading_account_id,hold_kind,source_scope,source_key,continuity_epoch_id,
            account_version_at_hold,account_status_at_hold,affected_from,affected_until,
            evidence,evidence_sha256,created_at)
         SELECT gen_random_uuid(),e.id,'RISK_INTERVAL_UNCERTAIN','ENGINE_RISK_CONTINUITY',$3::text,
                $3::text::uuid,
                e.version,e.status,$4::timestamptz,$5,e.document,
                encode(sha256(convert_to(e.document::text,'UTF8')),'hex'),$5
           FROM evidence e
         ON CONFLICT (source_scope,source_key,trading_account_id) DO NOTHING`,
        [
          JSON.stringify(batch),
          JSON.stringify(input.evidence),
          input.epochId,
          input.affectedFrom === "-infinity" ? "-infinity" : input.affectedFrom.toISOString(),
          input.affectedUntil,
        ],
      );
    }
    return members.length;
  }
}
