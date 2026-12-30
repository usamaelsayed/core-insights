import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { forgetSaved } from "./drafts";
import { cacheClear, cacheGet, cachePut } from "./offline";

export type Company = { id: string; nameAr: string; nameEn: string; role: string; brandName: string | null; brandColor: string | null; brandLogo: string | null };
export type Me = { user: { id: string; fullName: string; email: string | null; phone: string | null }; companies: Company[] };

type Ctx = { me: Me | null | undefined; refresh: () => Promise<void>; logout: () => Promise<void> };
const SessionCtx = createContext<Ctx>(null!);

export function SessionProvider({ children }: { children: ReactNode }) {
  // undefined = still checking, null = signed out
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const refresh = useCallback(async () => {
    try {
      const now = await api<Me>("/auth/me");
      if (cacheGet<Me>("me")?.user.id !== now.user.id) cacheClear();
      cachePut("me", now);
      setMe(now);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { cacheClear(); return setMe(null); }
      // No signal: open as the person who was signed in here. The server still checks every request.
      const last = e instanceof ApiError ? undefined : cacheGet<Me>("me");
      if (!last) throw e;
      setMe((m) => m ?? last);
      window.addEventListener("online", () => void refresh().catch(() => {}), { once: true });
    }
  }, []);
  const logout = useCallback(async () => {
    await api("/auth/logout", { body: {} }).catch(() => {});
    forgetSaved();
    cacheClear();
    setMe(null);
  }, []);
  useEffect(() => {
    refresh();
    const onUnauth = () => setMe(null);
    window.addEventListener("ci:unauthorized", onUnauth);
    return () => window.removeEventListener("ci:unauthorized", onUnauth);
  }, [refresh]);
  return <SessionCtx.Provider value={{ me, refresh, logout }}>{children}</SessionCtx.Provider>;
}

export const useSession = () => useContext(SessionCtx);

/** Loads a GET endpoint and reloads whenever the path changes. keep: with no signal, show the last copy saved on this device. */
export function useApi<T = any>(path: string | null, keep = false) {
  const [state, setState] = useState<{ data?: T; error?: ApiError | Error; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => ({ data: s.data, loading: true }));
    api<T>(path)
      .then((data) => {
        if (keep) cachePut(`api:${path}`, data);
        if (live) setState({ data, loading: false });
      })
      .catch((error) => {
        const data = keep && !(error instanceof ApiError) ? cacheGet<T>(`api:${path}`) : undefined;
        if (live) setState(data === undefined ? { error, loading: false } : { data, loading: false });
      });
    return () => {
      live = false;
    };
  }, [path, tick]);
  return { ...state, reload: () => setTick((x) => x + 1) };
}
