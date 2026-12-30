import { useCallback, useEffect, useState } from 'react';
import { getErrorMessage } from '../../lib/api';

interface PollResult<T> {
  key: string;
  data: T | undefined;
  error: string | null;
  checkedAt: number;
}

export function useServerPoll<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  interval: number,
) {
  const [result, setResult] = useState<PollResult<T>>();
  const [busyKey, setBusyKey] = useState<string>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((current) => current + 1), []);

  useEffect(() => {
    let timer: number | undefined;
    let active: AbortController | undefined;

    const pause = () => {
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
    };

    const poll = async () => {
      if (document.hidden || active) return;
      const controller = new AbortController();
      active = controller;
      const started = Date.now();
      setBusyKey(key);
      try {
        const data = await load(controller.signal);
        if (!controller.signal.aborted) setResult({ key, data, error: null, checkedAt: Date.now() });
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult((previous) => ({
            key,
            data: previous?.key === key ? previous.data : undefined,
            error: getErrorMessage(error, 'Could not refresh server data'),
            checkedAt: Date.now(),
          }));
        }
      } finally {
        if (active === controller) {
          active = undefined;
          setBusyKey(undefined);
          timer = window.setTimeout(poll, Math.max(0, interval - (Date.now() - started)));
        }
      }
    };

    const visibility = () => {
      if (document.hidden) {
        pause();
        setBusyKey(undefined);
      } else {
        void poll();
      }
    };
    document.addEventListener('visibilitychange', visibility);
    void poll();
    return () => {
      pause();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [key, load, interval, revision]);

  return { result: result?.key === key ? result : undefined, busy: busyKey === key, refresh };
}
