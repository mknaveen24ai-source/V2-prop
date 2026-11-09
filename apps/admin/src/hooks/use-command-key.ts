import { useCallback, useRef } from "react";

/**
 * Idempotency keys that follow the request body. The same body (the fingerprint) keeps the same key,
 * so a lost response is retried as the identical command; a changed body gets a new key, and a
 * conflict or refusal calls `reset` so the next attempt is an explicit, newly confirmed command.
 */
export function useCommandKey() {
  const current = useRef<{ fingerprint: string; key: string } | null>(null);
  const keyFor = useCallback((fingerprint: string): string => {
    if (current.current?.fingerprint !== fingerprint)
      current.current = { fingerprint, key: crypto.randomUUID() };
    return current.current.key;
  }, []);
  const reset = useCallback(() => {
    current.current = null;
  }, []);
  return { keyFor, reset };
}
