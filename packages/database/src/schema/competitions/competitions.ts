import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { users } from "../identity/users.js";
import { tradingAccounts } from "../trading/trading-accounts.js";

export const COMPETITION_VISIBILITIES = ["PUBLIC"] as const;
export const COMPETITION_DATABASE_STATUSES = [
  "DRAFT",
  "REGISTRATION_OPEN",
  "WAITING_FOR_START",
  "ACTIVE",
  "ENDED",
  "FINALIZING",
  "COMPLETED",
  "CANCELLED",
] as const;
export const COMPETITION_DATABASE_PARTICIPANT_TYPES = [
  "REAL",
  "TEST",
  "DEMO",
  "SIMULATION",
] as const;
export const COMPETITION_DATABASE_ENTRY_STATUSES = [
  "REGISTERED",
  "ACTIVE",
  "ENDED",
  "DISQUALIFIED",
  "WITHDRAWN",
] as const;
export const COMPETITION_DATABASE_START_MODES = [
  "FIXED_SCHEDULE",
  "PARTICIPANT_THRESHOLD",
] as const;
export const COMPETITION_DATABASE_REWARD_TYPES = [
  "CASH",
  "FREE_CHALLENGE",
  "CERTIFICATE",
  "BADGE",
] as const;
export const COMPETITION_OPERATION_TYPES = [
  "START",
  "END",
  "FINALIZE",
  "REBUILD_RANKING",
  "FULFILL_REWARDS",
  "RECONCILE",
] as const;
export const COMPETITION_OPERATION_STATUSES = [
  "PENDING",
  "RUNNING",
  "SUCCEEDED",
  "RETRYABLE_FAILURE",
  "FINAL_FAILURE",
] as const;
export const COMPETITION_REWARD_STATUSES = [
  "PENDING",
  "KYC_REQUIRED",
  "READY",
  "FULFILLING",
  "FULFILLED",
  "FAILED",
  "REVOKED",
] as const;

export type CompetitionVisibility = (typeof COMPETITION_VISIBILITIES)[number];
export type CompetitionStatus = (typeof COMPETITION_DATABASE_STATUSES)[number];
export type CompetitionParticipantType = (typeof COMPETITION_DATABASE_PARTICIPANT_TYPES)[number];
export type CompetitionEntryStatus = (typeof COMPETITION_DATABASE_ENTRY_STATUSES)[number];
export type CompetitionStartMode = (typeof COMPETITION_DATABASE_START_MODES)[number];
export type CompetitionRewardType = (typeof COMPETITION_DATABASE_REWARD_TYPES)[number];
export type CompetitionOperationType = (typeof COMPETITION_OPERATION_TYPES)[number];
export type CompetitionOperationStatus = (typeof COMPETITION_OPERATION_STATUSES)[number];
export type CompetitionRewardStatus = (typeof COMPETITION_REWARD_STATUSES)[number];

export const competitions = pgTable(
  "competitions",
  {
    id: uuid("id").primaryKey(),
    publicCompetitionId: text("public_competition_id").notNull().unique(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    status: text("status").$type<CompetitionStatus>().notNull(),
    visibility: text("visibility").$type<CompetitionVisibility>().notNull(),
    startMode: text("start_mode").$type<CompetitionStartMode>().notNull(),
    registrationOpensAt: timestamp("registration_opens_at", { withTimezone: true }).notNull(),
    registrationClosesAt: timestamp("registration_closes_at", { withTimezone: true }).notNull(),
    scheduledStartAt: timestamp("scheduled_start_at", { withTimezone: true }),
    participantThreshold: integer("participant_threshold"),
    durationSeconds: integer("duration_seconds").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    maxRealParticipants: integer("max_real_participants"),
    realParticipantCount: integer("real_participant_count").default(0).notNull(),
    realEntriesPerUser: integer("real_entries_per_user").default(1).notNull(),
    eligibilityConfig: jsonb("eligibility_config")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    currentRuleVersion: integer("current_rule_version").notNull(),
    rankVersion: bigint("rank_version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    finalRankValidated: boolean("final_rank_validated").default(false).notNull(),
    createdByAdminId: uuid("created_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("competitions_status_schedule_idx").on(table.status, table.scheduledStartAt),
    index("competitions_status_end_idx").on(table.status, table.endsAt),
    check(
      "competitions_status_check",
      sql`${table.status} IN ('DRAFT','REGISTRATION_OPEN','WAITING_FOR_START','ACTIVE','ENDED','FINALIZING','COMPLETED','CANCELLED')`,
    ),
    check("competitions_visibility_check", sql`${table.visibility} = 'PUBLIC'`),
    check(
      "competitions_start_mode_check",
      sql`${table.startMode} IN ('FIXED_SCHEDULE','PARTICIPANT_THRESHOLD')`,
    ),
    check(
      "competitions_start_configuration_check",
      sql`(${table.startMode} = 'FIXED_SCHEDULE' AND ${table.scheduledStartAt} IS NOT NULL AND ${table.participantThreshold} IS NULL) OR (${table.startMode} = 'PARTICIPANT_THRESHOLD' AND ${table.participantThreshold} IS NOT NULL AND ${table.scheduledStartAt} IS NULL)`,
    ),
    check(
      "competitions_registration_window_check",
      sql`${table.registrationClosesAt} > ${table.registrationOpensAt}`,
    ),
    check("competitions_duration_check", sql`${table.durationSeconds} > 0`),
    check("competitions_capacity_check", sql`${table.maxRealParticipants} > 0`),
    check(
      "competitions_count_check",
      sql`${table.realParticipantCount} >= 0 AND (${table.maxRealParticipants} IS NULL OR ${table.realParticipantCount} <= ${table.maxRealParticipants})`,
    ),
    check("competitions_entry_limit_check", sql`${table.realEntriesPerUser} = 1`),
    check("competitions_rule_version_check", sql`${table.currentRuleVersion} >= 1`),
    check("competitions_version_check", sql`${table.version} >= 0 AND ${table.rankVersion} >= 0`),
  ],
);

export const competitionRuleVersions = pgTable(
  "competition_rule_versions",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "no action", onUpdate: "no action" }),
    version: integer("version").notNull(),
    ruleSnapshot: jsonb("rule_snapshot").notNull(),
    changeSummary: text("change_summary").notNull(),
    createdByAdminId: uuid("created_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("competition_rule_versions_competition_version_unique").on(
      table.competitionId,
      table.version,
    ),
    check("competition_rule_versions_version_check", sql`${table.version} >= 1`),
    check(
      "competition_rule_versions_summary_check",
      sql`length(btrim(${table.changeSummary})) >= 3`,
    ),
  ],
);

export const competitionEntries = pgTable(
  "competition_entries",
  {
    id: uuid("id").primaryKey(),
    publicEntryId: text("public_entry_id").notNull().unique(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "no action", onUpdate: "no action" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    participantType: text("participant_type").$type<CompetitionParticipantType>().notNull(),
    status: text("status").$type<CompetitionEntryStatus>().notNull(),
    registrationSequence: bigint("registration_sequence", { mode: "bigint" }).notNull(),
    publicAlias: text("public_alias").notNull(),
    ruleVersion: integer("rule_version").notNull(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    disqualifiedAt: timestamp("disqualified_at", { withTimezone: true }),
    finalBalance: numeric("final_balance", { precision: 24, scale: 8, mode: "string" }),
    finalEquity: numeric("final_equity", { precision: 24, scale: 8, mode: "string" }),
    maximumDrawdownPercent: numeric("maximum_drawdown_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    scoreReachedAt: timestamp("score_reached_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("competition_entries_competition_account_unique").on(
      table.competitionId,
      table.tradingAccountId,
    ),
    uniqueIndex("competition_entries_one_real_per_user_unique")
      .on(table.competitionId, table.userId)
      .where(sql`${table.participantType} = 'REAL'`),
    uniqueIndex("competition_entries_registration_sequence_unique").on(
      table.competitionId,
      table.registrationSequence,
    ),
    index("competition_entries_user_registered_idx").on(table.userId, table.registeredAt.desc()),
    index("competition_entries_competition_status_idx").on(table.competitionId, table.status),
    check(
      "competition_entries_participant_type_check",
      sql`${table.participantType} IN ('REAL','TEST','DEMO','SIMULATION')`,
    ),
    check(
      "competition_entries_status_check",
      sql`${table.status} IN ('REGISTERED','ACTIVE','ENDED','DISQUALIFIED','WITHDRAWN')`,
    ),
    check("competition_entries_rule_version_check", sql`${table.ruleVersion} >= 1`),
    check("competition_entries_drawdown_check", sql`${table.maximumDrawdownPercent} >= 0`),
    check("competition_entries_version_check", sql`${table.version} >= 0`),
  ],
);

export const competitionRankProjections = pgTable(
  "competition_rank_projections",
  {
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "no action", onUpdate: "no action" }),
    entryId: uuid("entry_id")
      .primaryKey()
      .references(() => competitionEntries.id, { onDelete: "no action", onUpdate: "no action" }),
    participantType: text("participant_type").$type<CompetitionParticipantType>().notNull(),
    rank: integer("rank"),
    prizeRank: integer("prize_rank"),
    score: numeric("score", { precision: 38, scale: 12, mode: "string" }).notNull(),
    profitPercent: numeric("profit_percent", {
      precision: 24,
      scale: 12,
      mode: "string",
    }).notNull(),
    netPnl: numeric("net_pnl", { precision: 24, scale: 8, mode: "string" }).notNull(),
    maximumDrawdownPercent: numeric("maximum_drawdown_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }).notNull(),
    prizeEligible: boolean("prize_eligible").notNull(),
    isFinal: boolean("is_final").notNull(),
    rankVersion: bigint("rank_version", { mode: "bigint" }).notNull(),
    calculatedAt: timestamp("calculated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("competition_rank_projection_rank_idx").on(table.competitionId, table.rank),
    index("competition_rank_projection_prize_idx").on(table.competitionId, table.prizeRank),
    check(
      "competition_rank_projection_type_check",
      sql`${table.participantType} IN ('REAL','TEST','DEMO','SIMULATION')`,
    ),
    check(
      "competition_rank_projection_prize_check",
      sql`(${table.participantType} = 'REAL' AND (${table.prizeEligible} = false OR ${table.prizeRank} IS NOT NULL)) OR (${table.participantType} <> 'REAL' AND ${table.prizeEligible} = false AND ${table.prizeRank} IS NULL)`,
    ),
    check("competition_rank_projection_version_check", sql`${table.rankVersion} >= 1`),
  ],
);

export const competitionDisqualifications = pgTable(
  "competition_disqualifications",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => competitionEntries.id),
    source: text("source").notNull(),
    ruleCode: text("rule_code").notNull(),
    reason: text("reason").notNull(),
    evidence: jsonb("evidence")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    actorType: text("actor_type").notNull(),
    actorId: uuid("actor_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("competition_disqualifications_entry_idx").on(table.entryId, table.createdAt),
    check("competition_disqualifications_reason_check", sql`length(btrim(${table.reason})) >= 3`),
  ],
);

export const competitionCorrections = pgTable(
  "competition_corrections",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => competitionEntries.id),
    correctionType: text("correction_type").notNull(),
    beforeSnapshot: jsonb("before_snapshot").notNull(),
    afterSnapshot: jsonb("after_snapshot").notNull(),
    impactAssessment: text("impact_assessment").notNull(),
    reason: text("reason").notNull(),
    createdByAdminId: uuid("created_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("competition_corrections_entry_idx").on(table.entryId, table.createdAt),
    check("competition_corrections_reason_check", sql`length(btrim(${table.reason})) >= 3`),
    check(
      "competition_corrections_impact_check",
      sql`length(btrim(${table.impactAssessment})) >= 3`,
    ),
  ],
);

export const competitionRewardDefinitions = pgTable(
  "competition_reward_definitions",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id),
    placementFrom: integer("placement_from").notNull(),
    placementTo: integer("placement_to").notNull(),
    rewardType: text("reward_type").$type<CompetitionRewardType>().notNull(),
    rewardConfig: jsonb("reward_config").notNull(),
    configVersion: integer("config_version").notNull(),
    createdByAdminId: uuid("created_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("competition_reward_definitions_competition_idx").on(
      table.competitionId,
      table.placementFrom,
    ),
    check(
      "competition_reward_definitions_placement_check",
      sql`${table.placementFrom} >= 1 AND ${table.placementTo} >= ${table.placementFrom}`,
    ),
    check(
      "competition_reward_definitions_type_check",
      sql`${table.rewardType} IN ('CASH','FREE_CHALLENGE','CERTIFICATE','BADGE')`,
    ),
    check("competition_reward_definitions_version_check", sql`${table.configVersion} >= 1`),
  ],
);

export const competitionPrizeAwards = pgTable(
  "competition_prize_awards",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => competitionEntries.id),
    rewardDefinitionId: uuid("reward_definition_id")
      .notNull()
      .references(() => competitionRewardDefinitions.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    participantType: text("participant_type").$type<CompetitionParticipantType>().notNull(),
    placement: integer("placement").notNull(),
    rewardType: text("reward_type").$type<CompetitionRewardType>().notNull(),
    configuredValue: jsonb("configured_value").notNull(),
    sourceConfigVersion: integer("source_config_version").notNull(),
    status: text("status").$type<CompetitionRewardStatus>().notNull(),
    failureCode: text("failure_code"),
    fulfillmentClaimId: uuid("fulfillment_claim_id"),
    fulfillmentStartedAt: timestamp("fulfillment_started_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("competition_prize_awards_logical_unique").on(
      table.competitionId,
      table.entryId,
      table.rewardDefinitionId,
    ),
    index("competition_prize_awards_user_idx").on(table.userId, table.createdAt.desc()),
    index("competition_prize_awards_status_idx").on(table.status, table.createdAt),
    check("competition_prize_awards_real_only_check", sql`${table.participantType} = 'REAL'`),
    check("competition_prize_awards_placement_check", sql`${table.placement} >= 1`),
    check(
      "competition_prize_awards_reward_type_check",
      sql`${table.rewardType} IN ('CASH','FREE_CHALLENGE','CERTIFICATE','BADGE')`,
    ),
    check(
      "competition_prize_awards_status_check",
      sql`${table.status} IN ('PENDING','KYC_REQUIRED','READY','FULFILLING','FULFILLED','FAILED','REVOKED')`,
    ),
    check("competition_prize_awards_version_check", sql`${table.version} >= 0`),
    check(
      "competition_prize_awards_claim_check",
      sql`${table.status} <> 'FULFILLING' OR (${table.fulfillmentClaimId} IS NOT NULL AND ${table.fulfillmentStartedAt} IS NOT NULL)`,
    ),
  ],
);

export const competitionCertificates = pgTable(
  "competition_certificates",
  {
    id: uuid("id").primaryKey(),
    awardId: uuid("award_id")
      .notNull()
      .unique()
      .references(() => competitionPrizeAwards.id),
    publicCertificateId: text("public_certificate_id").notNull().unique(),
    verificationHash: text("verification_hash").notNull().unique(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "competition_certificates_public_id_check",
      sql`length(btrim(${table.publicCertificateId})) >= 8`,
    ),
  ],
);

export const competitionBadges = pgTable(
  "competition_badges",
  {
    id: uuid("id").primaryKey(),
    awardId: uuid("award_id")
      .notNull()
      .unique()
      .references(() => competitionPrizeAwards.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    badgeKey: text("badge_key").notNull(),
    awardedAt: timestamp("awarded_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("competition_badges_user_key_unique").on(table.userId, table.badgeKey)],
);

export const competitionOperations = pgTable(
  "competition_operations",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id),
    operationType: text("operation_type").$type<CompetitionOperationType>().notNull(),
    deduplicationKey: text("deduplication_key").notNull().unique(),
    status: text("status").$type<CompetitionOperationStatus>().notNull(),
    attemptCount: integer("attempt_count").default(0).notNull(),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull(),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("competition_operations_claim_idx")
      .on(table.availableAt, table.createdAt)
      .where(sql`${table.status} IN ('PENDING','RETRYABLE_FAILURE')`),
    check(
      "competition_operations_type_check",
      sql`${table.operationType} IN ('START','END','FINALIZE','REBUILD_RANKING','FULFILL_REWARDS','RECONCILE')`,
    ),
    check(
      "competition_operations_status_check",
      sql`${table.status} IN ('PENDING','RUNNING','SUCCEEDED','RETRYABLE_FAILURE','FINAL_FAILURE')`,
    ),
    check("competition_operations_attempt_check", sql`${table.attemptCount} >= 0`),
  ],
);

export const competitionReconciliationIssues = pgTable(
  "competition_reconciliation_issues",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id),
    entryId: uuid("entry_id").references(() => competitionEntries.id),
    deduplicationKey: text("deduplication_key").notNull().unique(),
    issueCode: text("issue_code").notNull(),
    severity: text("severity").notNull(),
    evidence: jsonb("evidence").notNull(),
    status: text("status").notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByAdminId: uuid("resolved_by_admin_id").references(() => adminIdentities.id),
    resolution: text("resolution"),
  },
  (table) => [
    index("competition_reconciliation_open_idx")
      .on(table.competitionId, table.detectedAt)
      .where(sql`${table.status} = 'OPEN'`),
    check(
      "competition_reconciliation_severity_check",
      sql`${table.severity} IN ('WARNING','CRITICAL')`,
    ),
    check("competition_reconciliation_status_check", sql`${table.status} IN ('OPEN','RESOLVED')`),
  ],
);

export const competitionAuditEvents = pgTable(
  "competition_audit_events",
  {
    id: uuid("id").primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id),
    entryId: uuid("entry_id").references(() => competitionEntries.id),
    eventType: text("event_type").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: uuid("actor_id"),
    reason: text("reason"),
    beforeSnapshot: jsonb("before_snapshot"),
    afterSnapshot: jsonb("after_snapshot"),
    requestId: text("request_id"),
    correlationId: text("correlation_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("competition_audit_events_competition_idx").on(
      table.competitionId,
      table.createdAt.desc(),
    ),
  ],
);

export type Competition = typeof competitions.$inferSelect;
export type NewCompetition = typeof competitions.$inferInsert;
export type CompetitionRuleVersion = typeof competitionRuleVersions.$inferSelect;
export type NewCompetitionRuleVersion = typeof competitionRuleVersions.$inferInsert;
export type CompetitionEntry = typeof competitionEntries.$inferSelect;
export type NewCompetitionEntry = typeof competitionEntries.$inferInsert;
export type CompetitionRankProjection = typeof competitionRankProjections.$inferSelect;
export type NewCompetitionRankProjection = typeof competitionRankProjections.$inferInsert;
export type CompetitionPrizeAward = typeof competitionPrizeAwards.$inferSelect;
export type NewCompetitionPrizeAward = typeof competitionPrizeAwards.$inferInsert;
