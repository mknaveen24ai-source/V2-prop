import type { JsonObject } from "@propfirm/contracts/api";
import type { DatabaseClient } from "@propfirm/database";
import { challengeError } from "../domain/index.js";
interface AdminChallengeReviewQueueInput {
  readonly status?: "PENDING_ADMIN_REVIEW" | "HELD" | undefined;
  readonly search?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

interface ReviewRow extends Record<string, unknown> {
  attemptId: string;
  challengeId: string;
  publicAccountId: string;
  challengeType: string;
  phaseNumber: number;
  qualificationStatus: string | null;
  accountSize: string;
  userId: string;
  traderName: string | null;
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
  a.public_account_id AS "publicAccountId", c.challenge_type AS "challengeType", p.phase_number AS "phaseNumber",
  (SELECT rr.status FROM evaluation_qualifications q
     JOIN evaluation_qualification_reconciliations rr ON rr.qualification_id = q.id
    WHERE q.challenge_phase_attempt_id = a.id
    ORDER BY rr.sequence DESC LIMIT 1) AS "qualificationStatus",
  c.original_account_size::text AS "accountSize", u.id AS "userId",
  NULLIF(TRIM(CONCAT_WS(' ', profile.first_name, profile.last_name)), '') AS "traderName",
  u.email_original AS "traderEmail", a.status, a.version::text AS version,
  r.requested_at AS "requestedAt", r.eligibility_snapshot AS "eligibilitySnapshot"`;
const REVIEW_FROM = `FROM challenge_review_requests r
  JOIN challenge_phase_attempts a ON a.id = r.challenge_phase_attempt_id
  JOIN challenge_phases p ON p.id = a.challenge_phase_id
  JOIN challenges c ON c.id = p.challenge_id
  JOIN users u ON u.id = c.user_id
  LEFT JOIN trader_profiles profile ON profile.user_id = u.id`;

function summary(row: ReviewRow) {
  const decimal = (key: string) =>
    typeof row.eligibilitySnapshot[key] === "string" ? row.eligibilitySnapshot[key] : null;
  return {
    attemptId: row.attemptId,
    challengeId: row.challengeId,
    publicAccountId: row.publicAccountId,
    challengeType: row.challengeType,
    phaseNumber: row.phaseNumber,
    qualificationStatus: row.qualificationStatus,
    accountSize: row.accountSize,
    userId: row.userId,
    traderName: row.traderName,
    traderEmail: row.traderEmail,
    status: row.status,
    requestedAt: row.requestedAt.toISOString(),
    totalNetProfit: decimal("totalNetProfit"),
    profitTargetPct: decimal("profitTargetPct"),
    consistencyPct: decimal("consistencyPct"),
    settledBalance: decimal("settledBalance"),
  };
}

/** Read-only projection of immutable review evidence; lifecycle writes remain in their use case. */
export class DrizzleChallengeReviewQueryPersistence {
  constructor(private readonly database: DatabaseClient) {}

  async listAdminChallengeReviews(input: AdminChallengeReviewQueueInput) {
    const search = input.search?.trim() ?? "";
    const result = await this.database.query<ReviewRow>(
      `${REVIEW_SELECT} ${REVIEW_FROM}
      WHERE a.status = ANY($1::text[])
        AND ($2 = '' OR u.email_normalized ILIKE $3 ESCAPE '\\'
          OR a.public_account_id ILIKE $3 ESCAPE '\\')
      ORDER BY r.requested_at ASC, a.id ASC LIMIT $4 OFFSET $5`,
      [
        input.status ? [input.status] : ["PENDING_ADMIN_REVIEW", "HELD"],
        search,
        `%${search.replace(/[\\%_]/g, "\\$&")}%`,
        input.limit + 1,
        input.offset,
      ],
    );
    return {
      items: result.rows.slice(0, input.limit).map(summary),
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
    return {
      ...summary(row),
      version: row.version,
      trader: { userId: row.userId, name: row.traderName, email: row.traderEmail },
      eligibilitySnapshot: row.eligibilitySnapshot,
      reviewHistory: row.reviewHistory,
    };
  }
}
