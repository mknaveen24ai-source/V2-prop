import { internalServiceAuthorization } from "@propfirm/shared/auth";

/** Counts only, mirroring the API sweep summary (no account or user identifiers). */
export interface AccountLifecycleSweepSummary {
  readonly examined: number;
  readonly terminalized: number;
  readonly expiryMaterialized: number;
  readonly expiryAlreadyRecorded: number;
  readonly extendedOrRenewed: number;
  readonly holdReleased: number;
  readonly alreadyTerminal: number;
  readonly skippedLocked: number;
  readonly unresolvedCoverage: number;
  readonly failed: number;
  readonly maxLagSeconds: number | null;
  readonly more: boolean;
}

export interface AccountLifecycleApiClient {
  sweep(limit: number): Promise<AccountLifecycleSweepSummary>;
}

const COUNT_KEYS = [
  "examined",
  "terminalized",
  "expiryMaterialized",
  "expiryAlreadyRecorded",
  "extendedOrRenewed",
  "holdReleased",
  "alreadyTerminal",
  "skippedLocked",
  "unresolvedCoverage",
  "failed",
] as const;

/** RV5-1: counters the API may omit (absent means zero); a present value is still validated. */
const OPTIONAL_COUNT_KEYS: ReadonlySet<string> = new Set(["holdReleased"]);

const MAXIMUM_ATTEMPTS = 3;
const BASE_DELAY_MILLISECONDS = 250;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function parseSummary(body: unknown): AccountLifecycleSweepSummary {
  if (typeof body !== "object" || body === null || !("data" in body))
    throw new Error("ACCOUNT_LIFECYCLE_API_RESPONSE_INVALID");
  const data: unknown = body.data;
  if (typeof data !== "object" || data === null)
    throw new Error("ACCOUNT_LIFECYCLE_API_RESPONSE_INVALID");
  const record = data as Record<string, unknown>;
  const counts: Record<string, number> = {};
  for (const key of COUNT_KEYS) {
    const value = record[key] === undefined && OPTIONAL_COUNT_KEYS.has(key) ? 0 : record[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new Error("ACCOUNT_LIFECYCLE_API_RESPONSE_INVALID");
    counts[key] = value;
  }
  const lag = record["maxLagSeconds"];
  if (lag !== null && (typeof lag !== "number" || !Number.isSafeInteger(lag) || lag < 0))
    throw new Error("ACCOUNT_LIFECYCLE_API_RESPONSE_INVALID");
  if (typeof record["more"] !== "boolean")
    throw new Error("ACCOUNT_LIFECYCLE_API_RESPONSE_INVALID");
  return Object.freeze({
    ...(counts as Pick<AccountLifecycleSweepSummary, (typeof COUNT_KEYS)[number]>),
    maxLagSeconds: lag,
    more: record["more"],
  });
}

export class HttpAccountLifecycleApiClient implements AccountLifecycleApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly authSecret: string,
    private readonly requestTimeoutMilliseconds: number,
  ) {}

  /** The sweep is idempotent, so network failures, 429 and 5xx retry (at most 3 attempts). */
  async sweep(limit: number): Promise<AccountLifecycleSweepSummary> {
    for (let attempt = 0; ; attempt += 1) {
      const last = attempt + 1 >= MAXIMUM_ATTEMPTS;
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}/internal/account-lifecycle/sweep`, {
          method: "POST",
          headers: {
            authorization: internalServiceAuthorization(this.authSecret),
            "content-type": "application/json",
          },
          body: JSON.stringify({ limit }),
          signal: AbortSignal.timeout(this.requestTimeoutMilliseconds),
        });
      } catch (error) {
        if (last) throw error;
        await sleep(BASE_DELAY_MILLISECONDS * 2 ** attempt);
        continue;
      }
      if (response.ok) return parseSummary(await response.json());
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || last)
        throw new Error(`ACCOUNT_LIFECYCLE_API_${response.status.toString()}`);
      await sleep(BASE_DELAY_MILLISECONDS * 2 ** attempt);
    }
  }
}
