import { useSyncExternalStore } from "react";

/**
 * Server capability for the rolling financial actions (quote, purchase, renewal, Funded
 * activation, affiliate withdrawal). It is learned only from server answers: a refusal because the
 * rolling controllers are not registered marks the capability unavailable for the page session, a
 * successful answer marks it available, and until then it is unknown. A client flag never grants
 * it. Phase 9 registers the rolling controllers; nothing here changes at that point.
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
}

export function useRollingCapability(): RollingCapability {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readRollingCapability,
    readRollingCapability,
  );
}
