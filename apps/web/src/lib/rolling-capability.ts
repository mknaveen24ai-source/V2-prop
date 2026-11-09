import { useEffect, useSyncExternalStore } from "react";
import type { RollingBillingCapabilities } from "@propfirm/contracts/rolling-billing";
import { readBillingCapabilities } from "./billing-capabilities-api";

/**
 * Server capability for the rolling financial actions (quote, purchase, renewal, Funded
 * activation, affiliate withdrawal). It is learned only from server answers: a refusal because the
 * rolling controllers are not registered marks the capability unavailable for the page session, a
 * successful answer marks it available, and until then it is unknown. A client flag never grants
 * it.
 *
 * Phase 9 adds the server capability read (`GET /billing/capabilities`): a rolling surface is
 * available only when that read answered `phase: "LIVE"` and the boolean for the action is true.
 * Before the answer arrives, when the read failed, or when the phase is PREPARING or FROZEN, the
 * action stays unavailable (fail closed); the read never falls back to "enabled". A refusal learned
 * from an action itself (above) can still withdraw availability for the page session.
 */
export type RollingCapability = "UNKNOWN" | "AVAILABLE" | "UNAVAILABLE";

let capability: RollingCapability = "UNKNOWN";
const listeners = new Set<() => void>();

export function markRollingCapability(next: RollingCapability): void {
  if (capability === next) return;
  capability = next;
  for (const notify of listeners) notify();
}

export function readRollingCapability(): RollingCapability {
  return capability;
}

/** Test helper and session reset; not used by product code. */
export function resetRollingCapability(): void {
  markRollingCapability("UNKNOWN");
  setRollingServerCapabilityForTest("IDLE");
}

/** The rolling actions the server capability read gates. */
export type RollingAction = "rollingSale" | "fundedActivation" | "affiliateWithdrawals";

type ServerCapabilityState =
  | { readonly status: "IDLE" }
  | { readonly status: "LOADING"; readonly previous: ServerCapabilityState }
  | { readonly status: "READY"; readonly value: RollingBillingCapabilities; readonly at: number }
  | { readonly status: "ERROR"; readonly at: number };

/** A read newer than this is reused; each view refreshes at most this often (no polling). */
export const ROLLING_CAPABILITY_REUSE_MILLISECONDS = 30_000;

let serverState: ServerCapabilityState = { status: "IDLE" };
const serverListeners = new Set<() => void>();
let inFlight: Promise<void> | undefined;

function setServerState(next: ServerCapabilityState): void {
  serverState = next;
  for (const notify of serverListeners) notify();
}

function isFresh(state: ServerCapabilityState, now: number): boolean {
  return (
    (state.status === "READY" || state.status === "ERROR") &&
    now - state.at < ROLLING_CAPABILITY_REUSE_MILLISECONDS
  );
}

/** Reads the server capability once per view (deduplicated while in flight, reused for 30 s). */
export function refreshRollingServerCapability(): Promise<void> {
  if (inFlight !== undefined) return inFlight;
  if (isFresh(serverState, Date.now())) return Promise.resolve();
  setServerState({ status: "LOADING", previous: serverState });
  inFlight = readBillingCapabilities()
    .then(
      (value) => setServerState({ status: "READY", value, at: Date.now() }),
      () => setServerState({ status: "ERROR", at: Date.now() }),
    )
    .finally(() => {
      inFlight = undefined;
    });
  return inFlight;
}

/** The server allows the action only for a LIVE generation whose boolean is true. */
export function serverAllowsRollingAction(action: RollingAction): boolean {
  const state = serverState.status === "LOADING" ? serverState.previous : serverState;
  return state.status === "READY" && state.value.phase === "LIVE" && state.value[action];
}

/** Test helper: seeds a fresh server answer (or an error) without a network call. */
export function setRollingServerCapabilityForTest(
  value: RollingBillingCapabilities | "ERROR" | "IDLE",
): void {
  inFlight = undefined;
  setServerState(
    value === "IDLE"
      ? { status: "IDLE" }
      : value === "ERROR"
        ? { status: "ERROR", at: Date.now() }
        : { status: "READY", value, at: Date.now() },
  );
}

function subscribeServer(listener: () => void): () => void {
  serverListeners.add(listener);
  return () => serverListeners.delete(listener);
}

/**
 * AVAILABLE only when the server capability read allows the action (and no action refusal
 * withdrew it); UNKNOWN while the first read is pending; UNAVAILABLE otherwise, including a failed
 * read. Callers must treat anything but AVAILABLE as "do not offer the action".
 */
export function useRollingCapability(action: RollingAction = "rollingSale"): RollingCapability {
  const learned = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readRollingCapability,
    readRollingCapability,
  );
  const server = useSyncExternalStore(
    subscribeServer,
    () => serverState,
    () => serverState,
  );
  useEffect(() => {
    void refreshRollingServerCapability();
  }, []);
  if (serverAllowsRollingAction(action))
    return learned === "UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE";
  const pending =
    server.status === "IDLE" || (server.status === "LOADING" && server.previous.status !== "READY");
  return pending ? "UNKNOWN" : "UNAVAILABLE";
}
