import { useCallback, useEffect, useRef, useState } from "react";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The request could not be completed.";
}

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null }>({
    data: null,
    loading: true,
    error: null,
  });
  const [version, setVersion] = useState(0);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const activeLoad = useRef(load);
  const reload = useCallback(() => {
    setState({ data: null, loading: true, error: null });
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    activeLoad.current = load;
    const controller = new AbortController();
    const current = ++generation.current;
    setState({ data: null, loading: true, error: null });
    void load(controller.signal).then(
      (data) => {
        if (current === generation.current && !controller.signal.aborted) {
          setState({ data, loading: false, error: null });
          setVersion((value) => value + 1);
        }
      },
      (error: unknown) => {
        if (current === generation.current && !controller.signal.aborted)
          setState({ data: null, loading: false, error: errorMessage(error) });
      },
    );
    return () => {
      controller.abort();
      generation.current += 1;
    };
  }, [load, revision]);
  return activeLoad.current === load
    ? { ...state, reload, version }
    : { data: null, loading: true, error: null, reload, version };
}
