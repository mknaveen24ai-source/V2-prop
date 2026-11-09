import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Like `useResource`, but keeps the thrown error object so the page can tell forbidden, stale,
 * conflict, not-found and unavailable apart. A change of `load` aborts the in-flight request and
 * ignores its late result; aborted requests never surface as errors.
 */
export function useDetailedResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{
    data: T | null;
    loading: boolean;
    error: unknown;
    settled: typeof load | null;
  }>({ data: null, loading: true, error: null, settled: null });
  const [revision, setRevision] = useState(0);
  const silent = useRef(false);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  /** Refetch without blanking the page, so local notices and open dialogs survive. */
  const refresh = useCallback(() => {
    silent.current = true;
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    if (silent.current) silent.current = false;
    else setState({ data: null, loading: true, error: null, settled: null });
    void load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setState({ data, loading: false, error: null, settled: load });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ data: null, loading: false, error, settled: load });
      },
    );
    return () => controller.abort();
  }, [load, revision]);
  // A render that already holds a new `load` never shows the previous request's result.
  return state.settled === load || state.loading
    ? { data: state.data, loading: state.loading, error: state.error, reload, refresh }
    : { data: null, loading: true, error: null as unknown, reload, refresh };
}
