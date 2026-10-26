/** F-01/F-02 refusals. Codes carry the `RISK_FLAG_` prefix the API error filter publishes. */
export class RiskFlagError extends Error {
  override readonly name = "RiskFlagError";

  constructor(
    readonly code:
      | "RISK_FLAG_NOT_FOUND"
      | "RISK_FLAG_ALREADY_REVIEWED"
      | "RISK_FLAG_STALE_VERSION"
      | "RISK_FLAG_CURSOR_INVALID"
      | "RISK_FLAG_SCAN_UNAVAILABLE",
    message: string,
  ) {
    super(message);
  }
}
