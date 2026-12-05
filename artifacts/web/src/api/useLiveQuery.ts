import { useCallback, useEffect, useRef, useState } from 'react';

export const REFETCH_INTERVAL_MS = 15_000;

export interface LiveQuery<T> {
  data: T | undefined;
  error: Error | null;
  /** True until the first answer for the current key arrives. */
  isLoading: boolean;
  /** Counts successful fetches. It changes on every refetch, also when the data is the same. */
  fetchCount: number;
  refetch: () => Promise<void>;
  /** Replaces the cached data without a request. */
  setData: (updater: (current: T | undefined) => T | undefined) => void;
}

interface State<T> {
  key: string | null;
  data: T | undefined;
  error: Error | null;
  fetchCount: number;
}

interface Options {
  intervalMs?: number;
  /** Keeps the data of the previous key on screen while the new key loads. */
  keepPrevious?: boolean;
}

/**
 * Loads data for `key`, then loads it again on window focus and on a timer.
 * A null key turns the query off.
 */
export function useLiveQuery<T>(
  key: string | null,
  fetcher: () => Promise<T>,
  options: Options = {},
): LiveQuery<T> {
  const { intervalMs = REFETCH_INTERVAL_MS, keepPrevious = false } = options;
  const [state, setState] = useState<State<T>>({ key: null, data: undefined, error: null, fetchCount: 0 });
  const fetcherRef = useRef(fetcher);
  const seqRef = useRef(0);
  const lastStartRef = useRef(0);

  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  const run = useCallback(async () => {
    if (key === null) return;
    const seq = ++seqRef.current;
    lastStartRef.current = Date.now();
    try {
      const data = await fetcherRef.current();
      if (seq !== seqRef.current) return;
      setState((prev) => ({ key, data, error: null, fetchCount: prev.fetchCount + 1 }));
    } catch (cause) {
      if (seq !== seqRef.current) return;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      setState((prev) => ({
        key,
        data: prev.key === key ? prev.data : undefined,
        error,
        fetchCount: prev.fetchCount,
      }));
    }
  }, [key]);

  useEffect(() => {
    if (key === null) return;
    void run();

    // Focus and visibilitychange often fire together. One request is enough.
    const onWake = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastStartRef.current < 1000) return;
      void run();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void run();
    }, intervalMs);
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      seqRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [key, run, intervalMs]);

  const setData = useCallback(
    (updater: (current: T | undefined) => T | undefined) => {
      setState((prev) => (prev.key === key ? { ...prev, data: updater(prev.data) } : prev));
    },
    [key],
  );

  const isCurrent = state.key === key && key !== null;
  const data = isCurrent || (keepPrevious && key !== null) ? state.data : undefined;
  const error = isCurrent ? state.error : null;
  return {
    data,
    error,
    isLoading: key !== null && !isCurrent,
    fetchCount: state.fetchCount,
    refetch: run,
    setData,
  };
}
