import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { ChallengeOrderId, UserId } from "@propfirm/contracts/ids";
import {
  lockAccountsAndAssertRiskSettled,
  withTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { SystemClock } from "@propfirm/shared/time";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import {
  CreateChallengeUseCase,
  type AuthorizedChallengeCreationSpec,
} from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
  challengeCreationTransactionForDatabaseTransaction,
} from "../challenges/infrastructure/index.js";
import { buildProductSnapshot } from "../commerce/domain/index.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/index.js";

interface AwardAuthorityRow extends QueryResultRow {
  readonly id: string;
  readonly competition_id: string;
  readonly entry_id: string;
  readonly user_id: string;
  readonly reward_type: string;
  readonly configured_value: unknown;
  readonly status: string;
  readonly competition_status: string;
  readonly final_rank_validated: boolean;
  readonly entry_status: string;
  readonly participant_type: string;
}

interface ProductRow extends QueryResultRow {
  readonly id: string;
  readonly model_id: string | null;
  readonly model_rule_version_id: string | null;
  readonly product_version: number;
  readonly billing_kind: "ONE_TIME" | "WEEKLY";
  readonly challenge_type: string;
  readonly account_size: string;
  readonly base_price: string;
  readonly currency: string;
  readonly status: string;
}

interface ExistingResultRow extends QueryResultRow {
  readonly order_id: string;
  readonly public_order_id: string;
  readonly challenge_id: string;
  readonly trading_account_id: string;
  readonly public_account_id: string;
}

function challengeProductId(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("COMPETITION_REWARD_CONFIGURATION_INVALID");
  }
  const configured = (value as Record<string, unknown>)["challengeProductId"];
  if (typeof configured !== "string") {
    throw new Error("COMPETITION_REWARD_CONFIGURATION_INVALID");
  }
  return configured;
}

@Injectable()
export class CompetitionFreeChallengeService {
  private readonly challengeCreation: CreateChallengeUseCase;
  private readonly ruleResolver: DrizzleActiveChallengeRuleResolver;

  constructor(private readonly clients: RuntimeClients) {
    this.challengeCreation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(clients.database),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      new SystemClock(),
      { generate: randomUUID },
    );
    this.ruleResolver = new DrizzleActiveChallengeRuleResolver(clients.database);
  }

  async fulfill(awardId: string) {
    const existing = await this.#existing(awardId);
    if (existing !== undefined) return existing;
    const authorityResult = await this.clients.database.query<AwardAuthorityRow>(
      `SELECT award.id,award.competition_id,award.entry_id,award.user_id,award.reward_type,
              award.configured_value,award.status,competition.status AS competition_status,
              competition.final_rank_validated,entry.status AS entry_status,entry.participant_type
         FROM competition_prize_awards award
         JOIN competitions competition ON competition.id=award.competition_id
         JOIN competition_entries entry ON entry.id=award.entry_id
        WHERE award.id=$1`,
      [awardId],
    );
    const authority = authorityResult.rows[0];
    if (authority === undefined) throw new Error("COMPETITION_PRIZE_AWARD_NOT_FOUND");
    const productId = challengeProductId(authority.configured_value);
    const rules = await this.ruleResolver.current(productId);
    const preparedContext = await this.challengeCreation.prepareCreationContext();
    return withTransaction(this.clients.database.pool, async (transaction) => {
      // Account first (C3): the reward is a benefit of the entry account's risk outcome.
      const entry = await transaction.query<{ trading_account_id: string } & QueryResultRow>(
        "SELECT trading_account_id FROM competition_entries WHERE id=$1",
        [authority.entry_id],
      );
      if (entry.rows[0] === undefined) throw new Error("COMPETITION_PRIZE_AWARD_NOT_FOUND");
      await lockAccountsAndAssertRiskSettled(transaction, [entry.rows[0].trading_account_id]);
      const lockedResult = await transaction.query<AwardAuthorityRow>(
        `SELECT award.id,award.competition_id,award.entry_id,award.user_id,award.reward_type,
                award.configured_value,award.status,competition.status AS competition_status,
                competition.final_rank_validated,entry.status AS entry_status,entry.participant_type
           FROM competition_prize_awards award
           JOIN competitions competition ON competition.id=award.competition_id
           JOIN competition_entries entry ON entry.id=award.entry_id
          WHERE award.id=$1 FOR UPDATE OF award`,
        [awardId],
      );
      const locked = lockedResult.rows[0];
      if (locked === undefined) throw new Error("COMPETITION_PRIZE_AWARD_NOT_FOUND");
      const replay = await this.#existingInTransaction(transaction, awardId);
      if (replay !== undefined) return replay;
      if (
        locked.reward_type !== "FREE_CHALLENGE" ||
        !["READY", "FULFILLING", "FULFILLED"].includes(locked.status) ||
        locked.competition_status !== "COMPLETED" ||
        !locked.final_rank_validated ||
        locked.participant_type !== "REAL" ||
        ["DISQUALIFIED", "WITHDRAWN"].includes(locked.entry_status)
      ) {
        throw new Error("COMPETITION_CHALLENGE_REWARD_NOT_ELIGIBLE");
      }
      if (challengeProductId(locked.configured_value) !== productId) {
        throw new Error("COMPETITION_REWARD_CONFIGURATION_CHANGED");
      }
      const productResult = await transaction.query<ProductRow>(
        `SELECT id,model_id,model_rule_version_id,product_version,challenge_type,account_size,
                base_price,billing_kind,currency,status
           FROM challenge_products WHERE id=$1 FOR SHARE`,
        [productId],
      );
      const product = productResult.rows[0];
      if (product === undefined) throw new Error("CHALLENGE_PRODUCT_NOT_FOUND");
      let activeRuleVersionId = product.model_rule_version_id;
      if (product.model_id !== null) {
        const active = await transaction.query<{ id: string } & QueryResultRow>(
          `SELECT id FROM challenge_model_rule_versions
            WHERE model_id=$1 AND status='ACTIVE' AND effective_at<=$2 FOR SHARE`,
          [product.model_id, preparedContext.startedAt],
        );
        if (active.rows.length !== 1 || active.rows[0] === undefined) {
          throw new Error("CHALLENGE_RULE_CONFIGURATION_INVALID");
        }
        activeRuleVersionId = active.rows[0].id;
      }
      const canonicalRuleVersionId = rules.ruleSnapshot["modelRuleVersionId"];
      if (
        activeRuleVersionId !== null &&
        (typeof canonicalRuleVersionId !== "string" ||
          canonicalRuleVersionId !== activeRuleVersionId)
      ) {
        throw new Error("CHALLENGE_RULE_CONFIGURATION_CHANGED");
      }
      const snapshot = buildProductSnapshot(
        {
          id: product.id,
          productVersion: product.product_version,
          challengeType: product.challenge_type,
          accountSize: product.account_size,
          basePrice: product.base_price,
          currency: product.currency,
          status: product.status,
          billingKind: product.billing_kind,
          modelId: product.model_id,
          modelRuleVersionId: activeRuleVersionId,
        },
        rules.ruleSnapshot,
        rules.ruleSnapshotVersion,
      );
      const orderId = randomUUID();
      let publicOrderId = randomUUID();
      if (publicOrderId === orderId) publicOrderId = randomUUID();
      await transaction.query(
        `INSERT INTO challenge_orders
           (id,public_order_id,checkout_id,source,competition_prize_award_id,user_id,
            challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,
            currency,code_application_type,status,created_at,updated_at,completed_at,version)
         VALUES ($1,$2,NULL,'COMPETITION',$3,$4,$5,$6::jsonb,0,0,0,'USD','NONE','COMPLETED',
                 $7,$7,$7,0)`,
        [
          orderId,
          publicOrderId,
          awardId,
          locked.user_id,
          productId,
          JSON.stringify(snapshot),
          preparedContext.startedAt,
        ],
      );
      const spec: AuthorizedChallengeCreationSpec = {
        orderId: orderId as ChallengeOrderId,
        orderStatus: "COMPLETED",
        userId: locked.user_id as UserId,
        challengeType: snapshot.challengeType,
        accountSize: snapshot.accountSize,
        productVersion: snapshot.productVersion,
        ruleSnapshot: snapshot.ruleSnapshot,
        ruleSnapshotVersion: snapshot.ruleSnapshotVersion,
        ...(snapshot.challengeModelId === undefined
          ? {}
          : { challengeModelId: snapshot.challengeModelId }),
        ...(snapshot.modelId === undefined ? {} : { modelId: snapshot.modelId }),
        ...(snapshot.modelRuleVersionId === undefined
          ? {}
          : { modelRuleVersionId: snapshot.modelRuleVersionId }),
      };
      const created = await this.challengeCreation.executeInTransaction(
        challengeCreationTransactionForDatabaseTransaction(transaction),
        spec,
        preparedContext,
      );
      await transaction.query(
        `INSERT INTO competition_audit_events
           (id,competition_id,entry_id,event_type,actor_type,after_snapshot,created_at)
         VALUES ($1,$2,$3,'FREE_CHALLENGE_PROVISIONED','SYSTEM',$4::jsonb,$5)`,
        [
          randomUUID(),
          locked.competition_id,
          locked.entry_id,
          JSON.stringify({ awardId, orderId, challengeId: created.challengeId }),
          preparedContext.startedAt,
        ],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'CompetitionFreeChallengeCreated','Competition',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          locked.competition_id,
          JSON.stringify({
            competitionId: locked.competition_id,
            awardId,
            orderId,
            challengeId: created.challengeId,
            tradingAccountId: created.tradingAccountId,
          }),
          preparedContext.startedAt,
        ],
      );
      return Object.freeze({
        orderId,
        publicOrderId,
        challengeId: created.challengeId,
        tradingAccountId: created.tradingAccountId,
        publicAccountId: created.publicAccountId,
      });
    });
  }

  async #existing(awardId: string) {
    const result = await this.clients.database.query<ExistingResultRow>(
      `SELECT challenge_order.id AS order_id,challenge_order.public_order_id,
              challenge.id AS challenge_id,attempt.trading_account_id,account.public_account_id
         FROM challenge_orders challenge_order
         JOIN challenges challenge ON challenge.challenge_order_id=challenge_order.id
         JOIN challenge_phases phase ON phase.challenge_id=challenge.id AND phase.phase_number=1
         JOIN challenge_phase_attempts attempt ON attempt.challenge_phase_id=phase.id AND attempt.attempt_number=1
         JOIN trading_accounts account ON account.id=attempt.trading_account_id
        WHERE challenge_order.competition_prize_award_id=$1`,
      [awardId],
    );
    return this.#result(result.rows[0]);
  }

  async #existingInTransaction(
    transaction: Parameters<typeof challengeCreationTransactionForDatabaseTransaction>[0],
    awardId: string,
  ) {
    const result = await transaction.query<ExistingResultRow>(
      `SELECT challenge_order.id AS order_id,challenge_order.public_order_id,
              challenge.id AS challenge_id,attempt.trading_account_id,account.public_account_id
         FROM challenge_orders challenge_order
         JOIN challenges challenge ON challenge.challenge_order_id=challenge_order.id
         JOIN challenge_phases phase ON phase.challenge_id=challenge.id AND phase.phase_number=1
         JOIN challenge_phase_attempts attempt ON attempt.challenge_phase_id=phase.id AND attempt.attempt_number=1
         JOIN trading_accounts account ON account.id=attempt.trading_account_id
        WHERE challenge_order.competition_prize_award_id=$1`,
      [awardId],
    );
    return this.#result(result.rows[0]);
  }

  #result(row: ExistingResultRow | undefined) {
    if (row === undefined) return undefined;
    return Object.freeze({
      orderId: row.order_id,
      publicOrderId: row.public_order_id,
      challengeId: row.challenge_id,
      tradingAccountId: row.trading_account_id,
      publicAccountId: row.public_account_id,
    });
  }
}
