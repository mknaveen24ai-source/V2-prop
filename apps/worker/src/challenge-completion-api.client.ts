import { internalServiceAuthorization } from "@propfirm/shared/auth";

export type CompletionEvaluationResult =
  | "REQUESTED"
  | "REPLAYED"
  | "NOT_ELIGIBLE"
  | "UNRESOLVED_DEADLINE_TIE"
  // Phase 6 (lifecycle-mapped accounts): all acknowledged by the Worker.
  | "QUALIFIED"
  | "LIQUIDATION_PENDING"
  | "RISK_BLOCKED"
  | "REVIEW_REQUIRED";

const COMPLETION_RESULTS: readonly string[] = [
  "REQUESTED",
  "REPLAYED",
  "NOT_ELIGIBLE",
  "UNRESOLVED_DEADLINE_TIE",
  "QUALIFIED",
  "LIQUIDATION_PENDING",
  "RISK_BLOCKED",
  "REVIEW_REQUIRED",
];

export interface ChallengeCompletionApiClient {
  evaluate(attemptId: string): Promise<CompletionEvaluationResult>;
}

export class HttpChallengeCompletionApiClient implements ChallengeCompletionApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly authSecret: string,
    private readonly requestTimeoutMilliseconds: number,
  ) {}

  async evaluate(attemptId: string): Promise<CompletionEvaluationResult> {
    const response = await fetch(
      `${this.baseUrl}/internal/challenges/attempts/${encodeURIComponent(attemptId)}/evaluate-completion`,
      {
        method: "POST",
        headers: { authorization: internalServiceAuthorization(this.authSecret) },
        signal: AbortSignal.timeout(this.requestTimeoutMilliseconds),
      },
    );
    if (!response.ok) throw new Error(`CHALLENGE_COMPLETION_API_${response.status.toString()}`);
    const body: unknown = await response.json();
    if (
      typeof body !== "object" ||
      body === null ||
      !("data" in body) ||
      typeof body.data !== "object" ||
      body.data === null ||
      !("type" in body.data)
    )
      throw new Error("CHALLENGE_COMPLETION_API_RESPONSE_INVALID");
    const result = body.data.type;
    if (typeof result !== "string" || !COMPLETION_RESULTS.includes(result))
      throw new Error("CHALLENGE_COMPLETION_API_RESPONSE_INVALID");
    return result as CompletionEvaluationResult;
  }
}
