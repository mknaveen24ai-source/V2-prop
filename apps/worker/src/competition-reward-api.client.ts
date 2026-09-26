import { internalServiceAuthorization } from "@propfirm/shared/auth";

export interface CompetitionRewardApiClient {
  fulfillFreeChallenge(awardId: string): Promise<Readonly<{ challengeId: string }>>;
}

export class HttpCompetitionRewardApiClient implements CompetitionRewardApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly authSecret: string,
    private readonly requestTimeoutMilliseconds: number,
  ) {}

  async fulfillFreeChallenge(awardId: string): Promise<Readonly<{ challengeId: string }>> {
    const response = await fetch(
      `${this.baseUrl}/internal/competitions/awards/${encodeURIComponent(awardId)}/fulfill-free-challenge`,
      {
        method: "POST",
        headers: {
          authorization: internalServiceAuthorization(this.authSecret),
          "content-type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(this.requestTimeoutMilliseconds),
      },
    );
    if (!response.ok) {
      throw new Error(`COMPETITION_REWARD_API_${response.status.toString()}`);
    }
    const body: unknown = await response.json();
    if (
      typeof body !== "object" ||
      body === null ||
      !("data" in body) ||
      typeof body.data !== "object" ||
      body.data === null ||
      !("challengeId" in body.data) ||
      typeof body.data.challengeId !== "string"
    ) {
      throw new Error("COMPETITION_REWARD_API_RESPONSE_INVALID");
    }
    return Object.freeze({ challengeId: body.data.challengeId });
  }
}
