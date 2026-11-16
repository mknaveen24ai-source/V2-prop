import type { JsonObject } from "@propfirm/contracts/api";
import type { DatabaseClient } from "@propfirm/database";
import {
  boundedContractDecimal,
  flattenAdminEvidence,
} from "../application/admin-evidence-flatten.js";
import { challengeError } from "../domain/index.js";
import {
  lazyProfileNameCodec,
  profileDisplayName,
  profileName,
  type NameDecryptor,
} from "../../users/application/profile-name.js";
interface AdminChallengeReviewQueueInput {
  readonly status?: "PENDING_ADMIN_REVIEW" | "HELD" | "PASSED" | "FAILED" | "EXPIRED" | undefined;
  readonly plan?: "ONE_STEP" | "TWO_STEP" | undefined;
  readonly phaseNumber?: number | undefined;
  readonly traderId?: string | undefined;
  readonly challengeId?: string | undefined;
  readonly search?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

interface ReviewRow extends Record<string, unknown> {
  attemptId: string;
  challengeId: string;
  publicAccountId: string;
  challengeType: string;
  phaseId: string;
  phaseNumber: number;
  attemptNumber: number;
  tradingAccountId: string;
  qualificationId: string | null;
  qualificationStatus: string | null;
  latestReconciliationSequence: number | null;
  lifecycleVersion: string | null;
  accountSize: string;
  userId: string;
  first_name: string | null;
  last_name: string | null;
  first_name_encrypted: string | null;
  last_name_encrypted: string | null;
  traderEmail: string;
  status: string;
  version: string;
  requestedAt: Date;
  eligibilitySnapshot: JsonObject;
  reviewHistory: readonly {
    reviewId: string;
    decision: string;
    adminId: string;
    reason: string;
    notes: string | null;
    createdAt: string;
  }[];
}

const REVIEW_SELECT = `SELECT a.id AS "attemptId", c.id AS "challengeId",
  a.public_account_id AS "publicAccountId", c.challenge_type AS "challengeType",
  p.id AS "phaseId", p.phase_number AS "phaseNumber", a.attempt_number AS "attemptNumber",
  a.trading_account_id AS "tradingAccountId",
  (SELECT q.id FROM evaluation_qualifications q
    WHERE q.challenge_phase_attempt_id = a.id) AS "qualificationId",
  (SELECT rr.status FROM evaluation_qualifications q
     JOIN evaluation_qualification_reconciliations rr ON rr.qualification_id = q.id
    WHERE q.challenge_phase_attempt_id = a.id
    ORDER BY rr.sequence DESC LIMIT 1) AS "qualificationStatus",
  (SELECT rr.sequence FROM evaluation_qualifications q
     JOIN evaluation_qualification_reconciliations rr ON rr.qualification_id = q.id
    WHERE q.challenge_phase_attempt_id = a.id
    ORDER BY rr.sequence DESC LIMIT 1) AS "latestReconciliationSequence",
  (SELECT l.version::text FROM account_lifecycle_accounts m
     JOIN account_lifecycles l ON l.id = m.lifecycle_id
    WHERE m.trading_account_id = a.trading_account_id) AS "lifecycleVersion",
  c.original_account_size::text AS "accountSize", u.id AS "userId",
  profile.first_name, profile.last_name, profile.first_name_encrypted, profile.last_name_encrypted,
  u.email_original AS "traderEmail", a.status, a.version::text AS version,
  r.requested_at AS "requestedAt", r.eligibility_snapshot AS "eligibilitySnapshot"`;
const REVIEW_FROM = `FROM challenge_review_requests r
  JOIN challenge_phase_attempts a ON a.id = r.challenge_phase_attempt_id
  JOIN challenge_phases p ON p.id = a.challenge_phase_id
  JOIN challenges c ON c.id = p.challenge_id
  JOIN users u ON u.id = c.user_id
  LEFT JOIN trader_profiles profile ON profile.user_id = u.id`;

/** DB-02: `first last` from the decrypted names (the CONCAT moved out of SQL); unreadable gives null. */
function traderNameOf(row: ReviewRow, names: () => NameDecryptor): string | null {
  return profileDisplayName(profileName(row, names));
}

function summary(row: ReviewRow, names: () => NameDecryptor) {
  const decimal = (key: string) =>
    typeof row.eligibilitySnapshot[key] === "string"
      ? boundedContractDecimal(row.eligibilitySnapshot[key])
      : null;
  return {
    attemptId: row.attemptId,
    challengeId: row.challengeId,
    publicAccountId: row.publicAccountId,
    challengeType: row.challengeType,
    phaseId: row.phaseId,
    phaseNumber: row.phaseNumber,
    attemptNumber: row.attemptNumber,
    tradingAccountId: row.tradingAccountId,
    qualificationId: row.qualificationId,
    qualificationStatus: row.qualificationStatus,
    latestReconciliationSequence: row.latestReconciliationSequence,
    lifecycleVersion: row.lifecycleVersion,
    accountSize: row.accountSize,
    userId: row.userId,
    traderName: traderNameOf(row, names),
    traderEmail: row.traderEmail,
    status: row.status,
    version: row.version,
    requestedAt: row.requestedAt.toISOString(),
    totalNetProfit: decimal("totalNetProfit"),
    profitTargetPct: decimal("profitTargetPct"),
    consistencyPct: decimal("consistencyPct"),
    settledBalance: decimal("settledBalance"),
  };
}

/** Read-only projection of immutable review evidence; lifecycle writes remain in their use case. */
export class DrizzleChallengeReviewQueryPersistence {
  readonly #names = lazyProfileNameCodec();

  constructor(private readonly database: DatabaseClient) {}

  async listAdminChallengeReviews(input: AdminChallengeReviewQueueInput) {
    const search = input.search?.trim() ?? "";
    const result = await this.database.query<ReviewRow>(
      `${REVIEW_SELECT} ${REVIEW_FROM}
      WHERE a.status = ANY($1::text[])
        AND ($2 = '' OR u.email_normalized ILIKE $3 ESCAPE '\\'
          OR a.public_account_id ILIKE $3 ESCAPE '\\')
        AND ($6::text IS NULL OR c.challenge_type = $6)
        AND ($7::int IS NULL OR p.phase_number = $7)
        AND ($8::uuid IS NULL OR u.id = $8)
        AND ($9::uuid IS NULL OR c.id = $9)
      ORDER BY r.requested_at ASC, a.id ASC LIMIT $4 OFFSET $5`,
      [
        input.status ? [input.status] : ["PENDING_ADMIN_REVIEW", "HELD"],
        search,
        `%${search.replace(/[\\%_]/g, "\\$&")}%`,
        input.limit + 1,
        input.offset,
        input.plan ?? null,
        input.phaseNumber ?? null,
        input.traderId ?? null,
        input.challengeId ?? null,
      ],
    );
    return {
      items: result.rows.slice(0, input.limit).map((row) => summary(row, this.#names)),
      pagination: {
        limit: input.limit,
        offset: input.offset,
        hasMore: result.rows.length > input.limit,
      },
    };
  }

  async getAdminChallengeReviewDetail(attemptId: string) {
    // One statement gives status, evidence and history from the same database snapshot.
    const result = await this.database.query<ReviewRow>(
      `${REVIEW_SELECT},
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'reviewId', h.id, 'decision', h.decision, 'adminId', h.admin_id,
        'reason', h.reason, 'notes', h.notes, 'createdAt', h.created_at)
        ORDER BY h.created_at DESC, h.id DESC)
        FROM challenge_reviews h WHERE h.challenge_phase_attempt_id = a.id), '[]'::jsonb)
        AS "reviewHistory"
      ${REVIEW_FROM} WHERE a.id = $1`,
      [attemptId],
    );
    const row = result.rows[0];
    if (!row) throw challengeError("CHALLENGE_REVIEW_NOT_FOUND", "Challenge review was not found");
    const traderSummary = summary(row, this.#names);
    return {
      ...traderSummary,
      version: row.version,
      trader: { userId: row.userId, name: traderSummary.traderName, email: row.traderEmail },
      // The contract is scalar-only; nested evidence is projected to dotted keys, never reinterpreted.
      eligibilitySnapshot: flattenAdminEvidence(row.eligibilitySnapshot),
      reviewHistory: row.reviewHistory,
    };
  }
}
