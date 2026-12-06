import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from '../utils/api';

const POLL_ACTIVE_MS  = 60_000;   // 1 min while tab is visible
const POLL_HIDDEN_MS  = 900_000;  // 15 min while tab is hidden

export function useNotifications() {
  const [counts, setCounts] = useState(null);
  const timerRef = useRef(null);

  const fetch = useCallback(async () => {
    try {
      const data = await api.get('/notifications/summary');
      setCounts(data);
    } catch {
      // silently fail — don't interrupt the app
    }
  }, []);

  useEffect(() => {
    fetch();

    function schedule() {
      clearTimeout(timerRef.current);
      const ms = document.hidden ? POLL_HIDDEN_MS : POLL_ACTIVE_MS;
      timerRef.current = setTimeout(() => { fetch(); schedule(); }, ms);
    }

    schedule();
    document.addEventListener('visibilitychange', schedule);

    return () => {
      clearTimeout(timerRef.current);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [fetch]);

  return { counts, refresh: fetch };
}
