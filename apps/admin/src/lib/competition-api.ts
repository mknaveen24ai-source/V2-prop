import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin/competitions";
type Data = Record<string, unknown>;

function invalid(name: string): AdminApiError {
  return new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
}

function object(value: unknown, name: string): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(name);
  return value as Data;
}

function text(value: Data, key: string, name: string): string {
  const field = value[key];
  if (typeof field !== "string") throw invalid(name);
  return field;
}

function nullableText(value: Data, key: string, name: string): string | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "string") throw invalid(name);
  return field;
}

function integer(value: Data, key: string, name: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isSafeInteger(field)) throw invalid(name);
  return field;
}

function nullableInteger(value: Data, key: string, name: string): number | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "number" || !Number.isSafeInteger(field)) throw invalid(name);
  return field;
}

function boolean(value: Data, key: string, name: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") throw invalid(name);
  return field;
}

export interface AdminCompetition {
  readonly id: string;
  readonly publicCompetitionId: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly status: string;
  readonly startMode: string;
  readonly registrationOpensAt: string;
  readonly registrationClosesAt: string;
  readonly scheduledStartAt: string | null;
  readonly participantThreshold: number | null;
  readonly durationSeconds: number;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly endedAt: string | null;
  readonly finalizedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly capacity: Readonly<{
    maximum: number | null;
    registered: number;
    remaining: number | null;
  }>;
  readonly currentRuleVersion: number;
  readonly rankVersion: string;
  readonly finalRankValidated: boolean;
  readonly updatedAt: string;
  readonly version: string;
}

export interface AdminCompetitionDetail extends AdminCompetition {
  readonly eligibility: Data;
  readonly rules: Readonly<{ version: number; snapshot: Data }>;
  readonly rewards: readonly Readonly<{
    placementFrom: number;
    placementTo: number;
    rewardType: string;
    config: Data;
  }>[];
}

function competition(value: unknown): AdminCompetition {
  const row = object(value, "competition");
  const capacity = object(row["capacity"], "competition capacity");
  return {
    id: text(row, "id", "competition"),
    publicCompetitionId: text(row, "publicCompetitionId", "competition"),
    slug: text(row, "slug", "competition"),
    title: text(row, "title", "competition"),
    description: text(row, "description", "competition"),
    status: text(row, "status", "competition"),
    startMode: text(row, "startMode", "competition"),
    registrationOpensAt: text(row, "registrationOpensAt", "competition"),
    registrationClosesAt: text(row, "registrationClosesAt", "competition"),
    scheduledStartAt: nullableText(row, "scheduledStartAt", "competition"),
    participantThreshold: nullableInteger(row, "participantThreshold", "competition"),
    durationSeconds: integer(row, "durationSeconds", "competition"),
    startsAt: nullableText(row, "startsAt", "competition"),
    endsAt: nullableText(row, "endsAt", "competition"),
    endedAt: nullableText(row, "endedAt", "competition"),
    finalizedAt: nullableText(row, "finalizedAt", "competition"),
    completedAt: nullableText(row, "completedAt", "competition"),
    cancelledAt: nullableText(row, "cancelledAt", "competition"),
    capacity: {
      maximum: nullableInteger(capacity, "maximum", "competition capacity"),
      registered: integer(capacity, "registered", "competition capacity"),
      remaining: nullableInteger(capacity, "remaining", "competition capacity"),
    },
    currentRuleVersion: integer(row, "currentRuleVersion", "competition"),
    rankVersion: text(row, "rankVersion", "competition"),
    finalRankValidated: boolean(row, "finalRankValidated", "competition"),
    updatedAt: text(row, "updatedAt", "competition"),
    version: text(row, "version", "competition"),
  };
}

function detail(value: unknown): AdminCompetitionDetail {
  const row = object(value, "competition detail");
  const rules = object(row["rules"], "competition rules");
  const rewards = row["rewards"];
  if (!Array.isArray(rewards)) throw invalid("competition rewards");
  return {
    ...competition(row),
    eligibility: object(row["eligibility"], "eligibility"),
    rules: {
      version: integer(rules, "version", "competition rules"),
      snapshot: object(rules["snapshot"], "rule snapshot"),
    },
    rewards: rewards.map((value) => {
      const reward = object(value, "reward definition");
      return {
        placementFrom: integer(reward, "placementFrom", "reward definition"),
        placementTo: integer(reward, "placementTo", "reward definition"),
        rewardType: text(reward, "rewardType", "reward definition"),
        config: object(reward["config"], "reward configuration"),
      };
    }),
  };
}

export interface AdminCompetitionEntry {
  readonly id: string;
  readonly publicEntryId: string;
  readonly competitionId: string;
  readonly tradingAccountId: string;
  readonly publicAccountId: string | null;
  readonly participantType: string;
  readonly status: string;
  readonly publicAlias: string;
  readonly registeredAt: string;
  readonly activatedAt: string | null;
  readonly endedAt: string | null;
  readonly disqualifiedAt: string | null;
  readonly finalBalance: string | null;
  readonly finalEquity: string | null;
  readonly maximumDrawdownPercent: string;
  readonly version: string;
}

function entry(value: unknown): AdminCompetitionEntry {
  const row = object(value, "competition entry");
  return {
    id: text(row, "id", "competition entry"),
    publicEntryId: text(row, "publicEntryId", "competition entry"),
    competitionId: text(row, "competitionId", "competition entry"),
    tradingAccountId: text(row, "tradingAccountId", "competition entry"),
    publicAccountId: nullableText(row, "publicAccountId", "competition entry"),
    participantType: text(row, "participantType", "competition entry"),
    status: text(row, "status", "competition entry"),
    publicAlias: text(row, "publicAlias", "competition entry"),
    registeredAt: text(row, "registeredAt", "competition entry"),
    activatedAt: nullableText(row, "activatedAt", "competition entry"),
    endedAt: nullableText(row, "endedAt", "competition entry"),
    disqualifiedAt: nullableText(row, "disqualifiedAt", "competition entry"),
    finalBalance: nullableText(row, "finalBalance", "competition entry"),
    finalEquity: nullableText(row, "finalEquity", "competition entry"),
    maximumDrawdownPercent: text(row, "maximumDrawdownPercent", "competition entry"),
    version: text(row, "version", "competition entry"),
  };
}

export interface ReconciliationIssue {
  readonly id: string;
  readonly entryId: string | null;
  readonly issueCode: string;
  readonly severity: string;
  readonly evidence: unknown;
  readonly status: string;
  readonly detectedAt: string;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
}

export interface CompetitionRewardView {
  readonly definitions: readonly Data[];
  readonly awards: readonly Data[];
}

export async function competitions(signal?: AbortSignal): Promise<readonly AdminCompetition[]> {
  const value = await adminClient.request(`${API}?limit=100`, {
    authenticated: true,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!Array.isArray(value)) throw invalid("competitions");
  return value.map(competition);
}

export async function competitionDetail(
  id: string,
  signal?: AbortSignal,
): Promise<AdminCompetitionDetail> {
  return detail(
    await adminClient.request(`${API}/${encodeURIComponent(id)}`, {
      authenticated: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );
}

export interface CompetitionOperationsHealth {
  readonly competitionId: string;
  readonly generatedAt: string;
  readonly rankCalculatedAt: string | null;
  readonly rankLagSeconds: number | null;
  readonly pendingOperations: number;
  readonly runningOperations: number;
  readonly staleOperations: number;
  readonly failedOperations: number;
  readonly openCriticalIssues: number;
  readonly unsettledRealEntries: number;
  readonly rewardsReady: number;
  readonly rewardsFailed: number;
  readonly rewardsStaleFulfilling: number;
  readonly unpublishedEvents: number;
}

export async function competitionOperationsHealth(
  id: string,
  signal?: AbortSignal,
): Promise<CompetitionOperationsHealth> {
  const row = object(
    await adminClient.request(`${API}/${encodeURIComponent(id)}/health`, {
      authenticated: true,
      ...(signal === undefined ? {} : { signal }),
    }),
    "competition operational health",
  );
  return Object.freeze({
    competitionId: text(row, "competitionId", "competition operational health"),
    generatedAt: text(row, "generatedAt", "competition operational health"),
    rankCalculatedAt: nullableText(row, "rankCalculatedAt", "competition operational health"),
    rankLagSeconds: nullableInteger(row, "rankLagSeconds", "competition operational health"),
    pendingOperations: integer(row, "pendingOperations", "competition operational health"),
    runningOperations: integer(row, "runningOperations", "competition operational health"),
    staleOperations: integer(row, "staleOperations", "competition operational health"),
    failedOperations: integer(row, "failedOperations", "competition operational health"),
    openCriticalIssues: integer(row, "openCriticalIssues", "competition operational health"),
    unsettledRealEntries: integer(row, "unsettledRealEntries", "competition operational health"),
    rewardsReady: integer(row, "rewardsReady", "competition operational health"),
    rewardsFailed: integer(row, "rewardsFailed", "competition operational health"),
    rewardsStaleFulfilling: integer(
      row,
      "rewardsStaleFulfilling",
      "competition operational health",
    ),
    unpublishedEvents: integer(row, "unpublishedEvents", "competition operational health"),
  });
}

export async function competitionParticipants(
  id: string,
  signal?: AbortSignal,
): Promise<readonly AdminCompetitionEntry[]> {
  const value = await adminClient.request(`${API}/${encodeURIComponent(id)}/participants`, {
    authenticated: true,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!Array.isArray(value)) throw invalid("competition participants");
  return value.map(entry);
}

export async function createTestCompetitionParticipant(
  id: string,
  input: Readonly<{
    userId: string;
    participantType: "TEST" | "DEMO" | "SIMULATION";
    publicAlias: string;
    reason: string;
    proof: string;
    idempotencyKey: string;
  }>,
): Promise<AdminCompetitionEntry> {
  return entry(
    await adminClient.request(`${API}/${encodeURIComponent(id)}/test-participants`, {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": input.proof },
      json: {
        userId: input.userId,
        participantType: input.participantType,
        publicAlias: input.publicAlias,
        reason: input.reason,
        confirmation: "CREATE TEST PARTICIPANT",
        idempotencyKey: input.idempotencyKey,
      },
    }),
  );
}

export async function competitionReconciliation(
  id: string,
  signal?: AbortSignal,
): Promise<readonly ReconciliationIssue[]> {
  const value = await adminClient.request(`${API}/${encodeURIComponent(id)}/reconciliation`, {
    authenticated: true,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!Array.isArray(value)) throw invalid("competition reconciliation");
  return value.map((item) => {
    const row = object(item, "reconciliation issue");
    return {
      id: text(row, "id", "reconciliation issue"),
      entryId: nullableText(row, "entryId", "reconciliation issue"),
      issueCode: text(row, "issueCode", "reconciliation issue"),
      severity: text(row, "severity", "reconciliation issue"),
      evidence: row["evidence"],
      status: text(row, "status", "reconciliation issue"),
      detectedAt: text(row, "detectedAt", "reconciliation issue"),
      resolvedAt: nullableText(row, "resolvedAt", "reconciliation issue"),
      resolution: nullableText(row, "resolution", "reconciliation issue"),
    };
  });
}

export async function competitionRewards(
  id: string,
  signal?: AbortSignal,
): Promise<CompetitionRewardView> {
  const row = object(
    await adminClient.request(`${API}/${encodeURIComponent(id)}/rewards`, {
      authenticated: true,
      ...(signal === undefined ? {} : { signal }),
    }),
    "competition rewards",
  );
  const definitions = row["definitions"];
  const awards = row["awards"];
  if (!Array.isArray(definitions) || !Array.isArray(awards)) throw invalid("competition rewards");
  return {
    definitions: definitions.map((item) => object(item, "reward definition")),
    awards: awards.map((item) => object(item, "award")),
  };
}

export async function reauthenticateCompetition(
  password: string,
  totpCode: string,
): Promise<string> {
  const row = object(
    await adminClient.request("/api/v1/admin/auth/reauth", {
      method: "POST",
      authenticated: true,
      json: { scope: "COMPETITION_GOVERNANCE", password, totpCode },
    }),
    "competition reauthentication",
  );
  if (row["reauthenticated"] !== true || row["scope"] !== "COMPETITION_GOVERNANCE")
    throw invalid("competition reauthentication");
  return text(row, "proof", "competition reauthentication");
}

export type CompetitionAction =
  "START" | "END" | "FINALIZE" | "REBUILD_RANKING" | "FULFILL_REWARDS" | "RECONCILE";

export async function runCompetitionAction(
  id: string,
  action: CompetitionAction,
  reason: string,
  confirmation: string,
  proof: string,
  idempotencyKey: string,
): Promise<void> {
  await adminClient.request(`${API}/${encodeURIComponent(id)}/actions/${action}`, {
    method: "POST",
    authenticated: true,
    headers: { "x-admin-reauth-proof": proof },
    json: { reason, confirmation, idempotencyKey },
  });
}

export async function openCompetitionRegistration(
  id: string,
  reason: string,
  proof: string,
  idempotencyKey: string,
): Promise<void> {
  await adminClient.request(`${API}/${encodeURIComponent(id)}/open-registration`, {
    method: "POST",
    authenticated: true,
    headers: { "x-admin-reauth-proof": proof },
    json: { reason, confirmation: "OPEN REGISTRATION", idempotencyKey },
  });
}

export async function cancelCompetition(
  id: string,
  reason: string,
  proof: string,
  idempotencyKey: string,
): Promise<void> {
  await adminClient.request(`${API}/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    authenticated: true,
    headers: { "x-admin-reauth-proof": proof },
    json: { reason, confirmation: "CANCEL COMPETITION", idempotencyKey },
  });
}

export async function disqualifyCompetitionEntry(
  id: string,
  entryId: string,
  input: Readonly<{
    reason: string;
    ruleCode: string;
    evidence: Data;
    proof: string;
    idempotencyKey: string;
  }>,
): Promise<void> {
  await adminClient.request(
    `${API}/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/disqualify`,
    {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": input.proof },
      json: {
        reason: input.reason,
        ruleCode: input.ruleCode,
        evidence: input.evidence,
        confirmation: "DISQUALIFY ENTRY",
        idempotencyKey: input.idempotencyKey,
      },
    },
  );
}

export async function correctCompetitionEntry(
  id: string,
  entryId: string,
  input: Readonly<{
    correctionType: "EXECUTION_ERROR" | "FEE_ERROR" | "DATA_ERROR" | "DQ_REVERSAL";
    correctedBalance: string;
    correctedEquity: string;
    correctedMaximumDrawdownPercent: string;
    reason: string;
    impactAssessment: string;
    proof: string;
    idempotencyKey: string;
  }>,
): Promise<void> {
  await adminClient.request(
    `${API}/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/correct`,
    {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": input.proof },
      json: {
        correctionType: input.correctionType,
        correctedBalance: input.correctedBalance,
        correctedEquity: input.correctedEquity,
        correctedMaximumDrawdownPercent: input.correctedMaximumDrawdownPercent,
        reason: input.reason,
        impactAssessment: input.impactAssessment,
        confirmation: "APPLY RANK CORRECTION",
        idempotencyKey: input.idempotencyKey,
      },
    },
  );
}

export async function createCompetition(input: unknown): Promise<AdminCompetitionDetail> {
  return detail(
    await adminClient.request(API, { method: "POST", authenticated: true, json: input }),
  );
}
