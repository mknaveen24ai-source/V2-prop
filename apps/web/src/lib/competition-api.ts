import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";

type Data = Record<string, unknown>;

function invalid(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned invalid competition data.",
    validation: undefined,
  });
}

function object(value: unknown): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as Data;
}

function envelope(value: unknown): unknown {
  return object(value)["data"];
}

function text(value: Data, key: string): string {
  const field = value[key];
  if (typeof field !== "string") throw invalid();
  return field;
}

function nullableText(value: Data, key: string): string | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "string") throw invalid();
  return field;
}

function integer(value: Data, key: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isSafeInteger(field)) throw invalid();
  return field;
}

function nullableInteger(value: Data, key: string): number | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "number" || !Number.isSafeInteger(field)) throw invalid();
  return field;
}

function boolean(value: Data, key: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") throw invalid();
  return field;
}

export interface CompetitionSummary {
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
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CompetitionRewardDefinition {
  readonly placementFrom: number;
  readonly placementTo: number;
  readonly rewardType: string;
  readonly config: Data;
}

export interface CompetitionDetail extends CompetitionSummary {
  readonly eligibility: Data;
  readonly rules: Readonly<{ version: number; snapshot: Data }>;
  readonly rewards: readonly CompetitionRewardDefinition[];
}

function summary(value: unknown): CompetitionSummary {
  const item = object(value);
  const capacity = object(item["capacity"]);
  return Object.freeze({
    id: text(item, "id"),
    publicCompetitionId: text(item, "publicCompetitionId"),
    slug: text(item, "slug"),
    title: text(item, "title"),
    description: text(item, "description"),
    status: text(item, "status"),
    startMode: text(item, "startMode"),
    registrationOpensAt: text(item, "registrationOpensAt"),
    registrationClosesAt: text(item, "registrationClosesAt"),
    scheduledStartAt: nullableText(item, "scheduledStartAt"),
    participantThreshold: nullableInteger(item, "participantThreshold"),
    durationSeconds: integer(item, "durationSeconds"),
    startsAt: nullableText(item, "startsAt"),
    endsAt: nullableText(item, "endsAt"),
    endedAt: nullableText(item, "endedAt"),
    finalizedAt: nullableText(item, "finalizedAt"),
    completedAt: nullableText(item, "completedAt"),
    cancelledAt: nullableText(item, "cancelledAt"),
    capacity: Object.freeze({
      maximum: nullableInteger(capacity, "maximum"),
      registered: integer(capacity, "registered"),
      remaining: nullableInteger(capacity, "remaining"),
    }),
    currentRuleVersion: integer(item, "currentRuleVersion"),
    rankVersion: text(item, "rankVersion"),
    finalRankValidated: boolean(item, "finalRankValidated"),
    createdAt: text(item, "createdAt"),
    updatedAt: text(item, "updatedAt"),
  });
}

function detail(value: unknown): CompetitionDetail {
  const item = object(value);
  const rules = object(item["rules"]);
  const rewards = item["rewards"];
  if (!Array.isArray(rewards)) throw invalid();
  return Object.freeze({
    ...summary(item),
    eligibility: object(item["eligibility"]),
    rules: Object.freeze({
      version: integer(rules, "version"),
      snapshot: object(rules["snapshot"]),
    }),
    rewards: Object.freeze(
      rewards.map((value): CompetitionRewardDefinition => {
        const reward = object(value);
        return Object.freeze({
          placementFrom: integer(reward, "placementFrom"),
          placementTo: integer(reward, "placementTo"),
          rewardType: text(reward, "rewardType"),
          config: object(reward["config"]),
        });
      }),
    ),
  });
}

export interface CompetitionEntry {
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
}

function entry(value: unknown): CompetitionEntry {
  const item = object(value);
  return Object.freeze({
    id: text(item, "id"),
    publicEntryId: text(item, "publicEntryId"),
    competitionId: text(item, "competitionId"),
    tradingAccountId: text(item, "tradingAccountId"),
    publicAccountId: nullableText(item, "publicAccountId"),
    participantType: text(item, "participantType"),
    status: text(item, "status"),
    publicAlias: text(item, "publicAlias"),
    registeredAt: text(item, "registeredAt"),
    activatedAt: nullableText(item, "activatedAt"),
    endedAt: nullableText(item, "endedAt"),
    disqualifiedAt: nullableText(item, "disqualifiedAt"),
    finalBalance: nullableText(item, "finalBalance"),
    finalEquity: nullableText(item, "finalEquity"),
    maximumDrawdownPercent: text(item, "maximumDrawdownPercent"),
  });
}

export interface CompetitionLeaderboardEntry {
  readonly rank: number;
  readonly prizeRank: number | null;
  readonly publicAlias: string;
  readonly publicEntryId: string;
  readonly status: string;
  readonly score: string;
  readonly profitPercent: string;
  readonly netPnl: string;
  readonly maximumDrawdownPercent: string;
  readonly prizeEligible: boolean;
  readonly rankVersion: string;
  readonly calculatedAt: string;
}

export interface CompetitionLeaderboard {
  readonly competitionId: string;
  readonly status: string;
  readonly authoritative: boolean;
  readonly rankVersion: string;
  readonly freshness: string | null;
  readonly final: boolean;
  readonly entries: readonly CompetitionLeaderboardEntry[];
}

export interface CompetitionAroundMe extends CompetitionLeaderboard {
  readonly ownRank: number | null;
}

function leaderboard(value: unknown): CompetitionLeaderboard {
  const item = object(value);
  const rows = item["entries"];
  if (!Array.isArray(rows)) throw invalid();
  return Object.freeze({
    competitionId: text(item, "competitionId"),
    status: text(item, "status"),
    authoritative: boolean(item, "authoritative"),
    rankVersion: text(item, "rankVersion"),
    freshness: nullableText(item, "freshness"),
    final: boolean(item, "final"),
    entries: Object.freeze(
      rows.map((value): CompetitionLeaderboardEntry => {
        const row = object(value);
        const rank = nullableInteger(row, "rank");
        if (rank === null) throw invalid();
        return Object.freeze({
          rank,
          prizeRank: nullableInteger(row, "prizeRank"),
          publicAlias: text(row, "publicAlias"),
          publicEntryId: text(row, "publicEntryId"),
          status: text(row, "status"),
          score: text(row, "score"),
          profitPercent: text(row, "profitPercent"),
          netPnl: text(row, "netPnl"),
          maximumDrawdownPercent: text(row, "maximumDrawdownPercent"),
          prizeEligible: boolean(row, "prizeEligible"),
          rankVersion: text(row, "rankVersion"),
          calculatedAt: text(row, "calculatedAt"),
        });
      }),
    ),
  });
}

export interface CompetitionAward {
  readonly id: string;
  readonly publicCompetitionId: string;
  readonly competitionTitle: string;
  readonly placement: number;
  readonly rewardType: string;
  readonly configuredValue: Data;
  readonly status: string;
  readonly createdAt: string;
  readonly fulfilledAt: string | null;
}

function award(value: unknown): CompetitionAward {
  const item = object(value);
  return Object.freeze({
    id: text(item, "id"),
    publicCompetitionId: text(item, "publicCompetitionId"),
    competitionTitle: text(item, "competitionTitle"),
    placement: integer(item, "placement"),
    rewardType: text(item, "rewardType"),
    configuredValue: object(item["configuredValue"]),
    status: text(item, "status"),
    createdAt: text(item, "createdAt"),
    fulfilledAt: nullableText(item, "fulfilledAt"),
  });
}

export async function listCompetitions(
  signal?: AbortSignal,
  client: ApiClient = createPublicApiClient(),
): Promise<readonly CompetitionSummary[]> {
  const value = envelope(
    await client.request<unknown>("/api/v1/competitions?limit=100", {
      ...(signal === undefined ? {} : { signal }),
    }),
  );
  if (!Array.isArray(value)) throw invalid();
  return Object.freeze(value.map(summary));
}

export async function getCompetition(
  competitionId: string,
  signal?: AbortSignal,
  client: ApiClient = createPublicApiClient(),
): Promise<CompetitionDetail> {
  return detail(
    envelope(
      await client.request<unknown>(`/api/v1/competitions/${encodeURIComponent(competitionId)}`, {
        ...(signal === undefined ? {} : { signal }),
      }),
    ),
  );
}

export async function getCompetitionEntry(
  competitionId: string,
  signal?: AbortSignal,
  client: ApiClient = createPublicApiClient(),
): Promise<CompetitionEntry | null> {
  const value = envelope(
    await client.request<unknown>(
      `/api/v1/competitions/${encodeURIComponent(competitionId)}/my-entry`,
      { ...(signal === undefined ? {} : { signal }) },
    ),
  );
  return value === null ? null : entry(value);
}

export async function getCompetitionLeaderboard(
  competitionId: string,
  signal?: AbortSignal,
  client: ApiClient = createPublicApiClient(),
  afterRank = 0,
): Promise<CompetitionLeaderboard> {
  return leaderboard(
    envelope(
      await client.request<unknown>(
        `/api/v1/competitions/${encodeURIComponent(competitionId)}/leaderboard?limit=100&afterRank=${afterRank}`,
        { ...(signal === undefined ? {} : { signal }) },
      ),
    ),
  );
}

export async function getCompetitionAroundMe(
  competitionId: string,
  signal?: AbortSignal,
  client: ApiClient = createPublicApiClient(),
): Promise<CompetitionAroundMe> {
  const value = envelope(
    await client.request<unknown>(
      `/api/v1/competitions/${encodeURIComponent(competitionId)}/leaderboard/me`,
      { ...(signal === undefined ? {} : { signal }) },
    ),
  );
  const row = object(value);
  return Object.freeze({ ...leaderboard(row), ownRank: nullableInteger(row, "ownRank") });
}

export async function joinCompetition(
  competitionId: string,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<CompetitionEntry> {
  return entry(
    envelope(
      await client.request<unknown>(
        `/api/v1/competitions/${encodeURIComponent(competitionId)}/register`,
        {
          method: "POST",
          headers: { "idempotency-key": idempotencyKey },
          json: {},
        },
      ),
    ),
  );
}

export async function listCompetitionAwards(
  signal?: AbortSignal,
  client: ApiClient = createPublicApiClient(),
): Promise<readonly CompetitionAward[]> {
  const value = envelope(
    await client.request<unknown>("/api/v1/competitions/rewards/me", {
      ...(signal === undefined ? {} : { signal }),
    }),
  );
  if (!Array.isArray(value)) throw invalid();
  return Object.freeze(value.map(award));
}

export async function requestCompetitionPrizePayout(
  input: Readonly<{
    awardId: string;
    password: string;
    destination: Readonly<{
      asset: "BTC" | "USDT";
      network: string;
      wallet: string;
      confirmWallet: string;
    }>;
  }>,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  await client.request("/api/v1/payouts/competition-prizes", {
    method: "POST",
    headers: { "idempotency-key": idempotencyKey },
    json: input,
  });
}
