import { createContext, useContext, useState, useEffect, useCallback } from 'react';
// [Eudora_claude BEGIN]
import { api, preCacheUserAudio } from '../utils/api';
// [Eudora_claude END]

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined); // undefined = loading
  const [loading, setLoading] = useState(true);

  // [Eudora_claude BEGIN]
  useEffect(() => {
    async function init() {
      // Ping first with a short cap — on slow/high-latency links (e.g. a kid's
      // phone over duckdns/Tailscale) the real /auth/me call can legitimately
      // take longer than a dead-server should. Splitting reachability from
      // the real fetch means a slow-but-alive server doesn't get treated the
      // same as an unreachable one.
      try {
        await api.ping(15000);
      } catch {
        setUser(null);
        setLoading(false);
        return;
      }
      try {
        const u = await api.get('/auth/me', 20000);
        setUser(u);
        if (u?.tts_available) preCacheUserAudio();
      } catch {
        setUser(null);
      } finally {
        setLoading(false);
      }
    }
    init();
  }, []);

  const login = useCallback(async (userId, pin) => {
    // 8s cap — a hung request used to leave PinPad showing "…" instead of the
    // "0" digit indefinitely (see PinPad.jsx). Fail fast instead.
    const u = await api.post('/auth/login', { userId, pin }, 8000);
    setUser(u);
    if (u?.tts_available) preCacheUserAudio();
    return u;
  }, []);
  // [Eudora_claude END]

  const logout = useCallback(async () => {
    await api.post('/auth/logout').catch(() => {});
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, setUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
