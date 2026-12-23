import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** For any save. Never claim that nothing was saved: a failed response can follow a completed write. */
export const SAVE_UNCONFIRMED = "This change wasn't confirmed. Check your connection and try again.";
/** Matches the time limit of a server-side workout override. */
export const DIRECT_WRITE_LIMIT_MS = 10_000;

interface UseSaveWithFeedbackOptions<T, R> {
  onSaved: (result: R, value: T) => void;
  /** Fixed user text. The real cause still goes to console.error. */
  message: string;
  /** Only for direct setDoc writes, which never reject while offline. */
  timeLimitMs?: number;
}

interface UseSaveWithFeedbackResult<T> {
  /** Never rejects. Ignores a second call while one is in flight. */
  run: (value: T) => Promise<void>;
  saving: boolean;
  error: string | null;
  clearError: () => void;
}

/**
 * Runs one save at a time and reports a failed or unconfirmed one as fixed text.
 *
 * With a time limit, the control is released once the limit passes, but the write
 * may still land. A late success then clears the error and calls onSaved, unless
 * a newer run has started. onSaved is always the latest closure, so anything that
 * must belong to the moment of the click has to travel in the value.
 */
export function useSaveWithFeedback<T, R = void>(
  save: (value: T) => Promise<R>,
  options: UseSaveWithFeedbackOptions<T, R>,
): UseSaveWithFeedbackResult<T> {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ save, options });
  const inFlight = useRef(false);
  const lastRun = useRef(0);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    latest.current = { save, options };
  });
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const run = useCallback(async (value: T) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const id = ++lastRun.current;
    const isLive = () => mounted.current && lastRun.current === id;
    const finish = (message: string | null) => {
      if (!isLive()) return;
      inFlight.current = false;
      setSaving(false);
      setError(message);
    };
    setError(null);
    setSaving(true);

    let limitPassed = false;
    const settled = (async () => latest.current.save(value))().then(
      (result) => {
        if (!isLive()) return;
        try {
          latest.current.options.onSaved(result, value);
        } catch (cause) {
          console.error(cause);
        }
        finish(null);
      },
      (cause) => {
        console.error(cause);
        // After the limit the error is already showing, or the user cleared it.
        if (!limitPassed) finish(latest.current.options.message);
      },
    );

    const { timeLimitMs } = latest.current.options;
    if (timeLimitMs === undefined) return settled;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        limitPassed = true;
        console.error(`Save not confirmed within ${timeLimitMs} ms`);
        finish(latest.current.options.message);
        resolve();
      }, timeLimitMs);
    });
    await Promise.race([settled, limit]);
    clearTimeout(timer);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { run, saving, error, clearError };
}
