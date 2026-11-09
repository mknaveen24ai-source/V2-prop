import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AccountLifecycleBatch } from "@propfirm/contracts/account-lifecycle";
import { readAccountLifecycles } from "../lib/account-lifecycle-api";
import {
  lifecycleClockAnchor,
  lifecycleDisplayNow,
  parseLifecycleInstant,
  type LifecycleClockAnchor,
} from "../lib/lifecycle-clock";

/** Presentation default: at most one fallback refresh per visible selection per minute. */
const FALLBACK_REFRESH_MILLISECONDS = 60_000;
/** An anchor older than this is shown as stale even when no request failed. */
const STALE_AFTER_MILLISECONDS = 90_000;

// One display tick shared by every mounted timer. It never makes a network request and it stops
// while the page is hidden (a hidden page re-anchors from the server when it becomes visible).
let tick = performance.now();
let interval: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}
function startTicking(): void {
  if (interval !== undefined || listeners.size === 0 || pageHidden()) return;
  tick = performance.now();
  interval = setInterval(() => {
    tick = performance.now();
    for (const notify of listeners) notify();
  }, 1000);
}
function stopTicking(): void {
  if (interval === undefined) return;
  clearInterval(interval);
  interval = undefined;
}
function onVisibilityForTick(): void {
  if (pageHidden()) {
    stopTicking();
    return;
  }
  tick = performance.now();
  startTicking();
  for (const notify of listeners) notify();
}
function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) document.addEventListener("visibilitychange", onVisibilityForTick);
  listeners.add(listener);
  startTicking();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTicking();
      document.removeEventListener("visibilitychange", onVisibilityForTick);
    }
  };
}
const snapshot = (): number => tick;

interface State {
  /** Sorted, de-duplicated account selection this state belongs to. */
  readonly selection: string;
  readonly status: "loading" | "ready" | "error";
  readonly batch: AccountLifecycleBatch | null;
  readonly anchor: LifecycleClockAnchor | null;
  /** True after hidden/offline time until the next server response re-anchors the clocks. */
  readonly reanchoring: boolean;
}

export interface AccountLifecyclesResource {
  readonly batch: AccountLifecycleBatch | null;
  readonly status: "loading" | "ready" | "error";
  /** Conservative server "now" in epoch milliseconds, or `null` before the first response. */
  readonly serverNow: number | null;
  /** Upper bound of the unknown transport delay of the current anchor. */
  readonly uncertaintyMilliseconds: number | null;
  readonly stale: boolean;
  readonly refresh: () => void;
}

export function useAccountLifecycles(accountIds: readonly string[]): AccountLifecyclesResource {
  const selection = [...new Set(accountIds)].sort().join("|");
  const monotonic = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [state, setState] = useState<State>({
    selection,
    status: "loading",
    batch: null,
    anchor: null,
    reanchoring: false,
  });
  const currentRequest = useRef<AbortController | null>(null);
  /** Request generation: a response from an older generation is discarded. */
  const generation = useRef(0);
  const refetchedDeadlines = useRef(new Set<string>());
  const lastAttempt = useRef(0);

  const refresh = useCallback(() => {
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    const requestGeneration = ++generation.current;
    const startedAt = performance.now();
    lastAttempt.current = startedAt;
    if (selection === "") return;
    const stillCurrent = () =>
      !controller.signal.aborted && requestGeneration === generation.current;
    void readAccountLifecycles(selection.split("|"), controller.signal)
      .then((batch) => {
        if (!stillCurrent()) return;
        setState({
          selection,
          status: "ready",
          batch,
          anchor: lifecycleClockAnchor(batch.asOf, startedAt, performance.now()),
          reanchoring: false,
        });
      })
      .catch(() => {
        if (!stillCurrent()) return;
        setState((previous) => {
          const same = previous.selection === selection;
          return {
            selection,
            status: "error",
            batch: same ? previous.batch : null,
            anchor: same ? previous.anchor : null,
            reanchoring: false,
          };
        });
      });
  }, [selection]);

  // Selection switch: abort the old request, forget old deadlines, load the new selection.
  useEffect(() => {
    refetchedDeadlines.current.clear();
    refresh();
    const reanchor = () => {
      if (document.visibilityState === "hidden") return;
      setState((previous) => ({ ...previous, reanchoring: true }));
      refresh();
    };
    window.addEventListener("online", reanchor);
    window.addEventListener("focus", reanchor);
    document.addEventListener("visibilitychange", reanchor);
    return () => {
      generation.current++;
      currentRequest.current?.abort();
      window.removeEventListener("online", reanchor);
      window.removeEventListener("focus", reanchor);
      document.removeEventListener("visibilitychange", reanchor);
    };
  }, [refresh]);

  const current = state.selection === selection ? state : null;
  const now = current?.anchor ? lifecycleDisplayNow(current.anchor, monotonic) : null;

  // Fallback refresh (at most one per minute) and one refetch per deadline that reaches zero.
  useEffect(() => {
    if (selection === "" || pageHidden() || navigator.onLine === false) return;
    if (performance.now() - lastAttempt.current >= FALLBACK_REFRESH_MILLISECONDS) {
      refresh();
      return;
    }
    if (!current?.batch || now === null) return;
    let reached = false;
    for (const item of current.batch.accounts) {
      if (item.result.model !== "ROLLING" || item.result.lifecycle.state !== "OPEN") continue;
      const { subscription, inactivity } = item.result.lifecycle;
      for (const deadline of [
        subscription.paidThrough,
        inactivity.deadlineAt,
        subscription.unpaidTerminationAt,
      ]) {
        if (deadline === null || parseLifecycleInstant(deadline) > now) continue;
        const identity = `${item.publicAccountId}:${deadline}`;
        if (refetchedDeadlines.current.has(identity)) continue;
        refetchedDeadlines.current.add(identity);
        reached = true;
      }
    }
    if (reached) refresh();
  }, [current, now, refresh, selection]);

  const anchor = current?.anchor ?? null;
  return {
    batch: current?.batch ?? null,
    status: current?.status ?? "loading",
    serverNow: now,
    uncertaintyMilliseconds: anchor?.uncertaintyMilliseconds ?? null,
    stale:
      current?.status === "error" ||
      current?.reanchoring === true ||
      (anchor !== null && monotonic - anchor.receivedMonotonic > STALE_AFTER_MILLISECONDS),
    refresh,
  };
}
