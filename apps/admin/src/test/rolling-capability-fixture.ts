import { ok } from "./fixtures";

/** A LIVE `GET /admin/billing/capabilities` answer; override fields per test. */
export const liveCapabilities = {
  model: "ROLLING",
  phase: "LIVE",
  generation: "1",
  rollingSale: true,
  fundedActivation: true,
  affiliateWithdrawals: true,
  payoutProceed: true,
  twoStepSale: true,
  asOf: "2026-11-08T12:00:00.000000Z",
} as const;

export const capabilitiesResponse = (overrides: Record<string, unknown> = {}): Response =>
  ok({ ...liveCapabilities, ...overrides });

export const isCapabilitiesUrl = (url: URL): boolean =>
  url.pathname.endsWith("/admin/billing/capabilities");
