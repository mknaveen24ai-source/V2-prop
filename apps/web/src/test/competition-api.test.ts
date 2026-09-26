import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../lib/api-client";
import {
  getCompetitionAroundMe,
  getCompetitionLeaderboard,
  listCompetitions,
} from "../lib/competition-api";

function response(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: { requestId: "competition-test" } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function clientFor(data: unknown) {
  const fetchSpy = vi.fn<typeof fetch>();
  fetchSpy.mockResolvedValue(response(data));
  const client = createApiClient({
    baseUrl: "https://api.example.test",
    fetchImplementation: fetchSpy,
    readCookies: () => "",
  });
  return { client, fetchSpy };
}

const competition = {
  id: "00000000-0000-4000-8000-000000000001",
  publicCompetitionId: "PZ-COMP-00000001",
  slug: "unlimited-race",
  title: "Unlimited race",
  description: "A no-fee competition with unlimited registration.",
  status: "REGISTRATION_OPEN",
  startMode: "FIXED_SCHEDULE",
  registrationOpensAt: "2026-09-24T00:00:00.000Z",
  registrationClosesAt: "2026-09-25T00:00:00.000Z",
  scheduledStartAt: "2026-09-26T00:00:00.000Z",
  participantThreshold: null,
  durationSeconds: 3600,
  startsAt: null,
  endsAt: null,
  endedAt: null,
  finalizedAt: null,
  completedAt: null,
  cancelledAt: null,
  capacity: { maximum: null, registered: 42, remaining: null },
  currentRuleVersion: 1,
  rankVersion: "3",
  finalRankValidated: false,
  createdAt: "2026-09-24T00:00:00.000Z",
  updatedAt: "2026-09-24T00:00:00.000Z",
};

const ranked = {
  rank: 251,
  prizeRank: 251,
  publicAlias: "Trader 251",
  publicEntryId: "PZ-CE-00000251",
  status: "ACTIVE",
  score: "3.5",
  profitPercent: "3.5",
  netPnl: "3500",
  maximumDrawdownPercent: "1.2",
  prizeEligible: true,
  rankVersion: "3",
  calculatedAt: "2026-09-24T12:00:00.000Z",
};

describe("competition browser API", () => {
  it("preserves the unlimited capacity contract without fabricating remaining slots", async () => {
    const { client } = clientFor([competition]);
    const rows = await listCompetitions(undefined, client);
    expect(rows[0]?.capacity).toEqual({ maximum: null, registered: 42, remaining: null });
  });

  it("requests an explicit leaderboard page and an independent around-me window", async () => {
    const data = {
      competitionId: competition.id,
      status: "ACTIVE",
      authoritative: true,
      rankVersion: "3",
      freshness: ranked.calculatedAt,
      final: false,
      entries: [ranked],
    };
    const { client, fetchSpy } = clientFor(data);
    const page = await getCompetitionLeaderboard(competition.id, undefined, client, 250);
    expect(page.entries[0]?.rank).toBe(251);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      `https://api.example.test/api/v1/competitions/${competition.id}/leaderboard?limit=100&afterRank=250`,
    );
    fetchSpy.mockResolvedValueOnce(response({ ...data, ownRank: 251 }));
    const around = await getCompetitionAroundMe(competition.id, undefined, client);
    expect(around.ownRank).toBe(251);
    expect(around.entries[0]?.publicEntryId).toBe(ranked.publicEntryId);
    expect(fetchSpy.mock.calls[1]?.[0]).toBe(
      `https://api.example.test/api/v1/competitions/${competition.id}/leaderboard/me`,
    );
  });

  it("rejects a malformed capacity instead of displaying a false quota", async () => {
    const { client } = clientFor([
      { ...competition, capacity: { maximum: "Unlimited", registered: 42, remaining: null } },
    ]);
    await expect(listCompetitions(undefined, client)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});
