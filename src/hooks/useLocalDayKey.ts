import { useEffect, useState } from 'react';
import { toLocalDateKey } from '../utils/sessionStats';

const msUntilNextLocalMidnight = () => {
  const now = new Date();
  const next = new Date(now);
  next.setHours(24, 0, 0, 50);
  return Math.max(1000, next.getTime() - now.getTime());
};

/**
 * Current local date as `YYYY-MM-DD`, updated at local midnight and when the
 * window becomes visible again (timers may be throttled while hidden).
 * Use it as a dependency for anything derived from "today".
 */
export function useLocalDayKey() {
  const [dayKey, setDayKey] = useState(() => toLocalDateKey(new Date()));

  useEffect(() => {
    const refresh = () => setDayKey(toLocalDateKey(new Date()));
    const timeoutId = window.setTimeout(refresh, msUntilNextLocalMidnight());
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearTimeout(timeoutId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
    // Re-arm the midnight timer each time the day changes.
  }, [dayKey]);

  return dayKey;
}
