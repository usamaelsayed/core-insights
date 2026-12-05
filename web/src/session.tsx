import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";

export type Company = { id: string; nameAr: string; nameEn: string; role: string; brandName: string | null; brandColor: string | null; brandLogo: string | null };
export type Me = { user: { id: string; fullName: string; email: string | null; phone: string | null }; companies: Company[] };

type Ctx = { me: Me | null | undefined; refresh: () => Promise<void>; logout: () => Promise<void> };
const SessionCtx = createContext<Ctx>(null!);

export function SessionProvider({ children }: { children: ReactNode }) {
  // undefined = still checking, null = signed out
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const refresh = useCallback(async () => {
    try {
      setMe(await api<Me>("/auth/me"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      else throw e;
    }
  }, []);
  const logout = useCallback(async () => {
    await api("/auth/logout", { body: {} }).catch(() => {});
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

/** Loads a GET endpoint and reloads whenever the path changes. */
export function useApi<T = any>(path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: ApiError | Error; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => ({ data: s.data, loading: true }));
    api<T>(path)
      .then((data) => live && setState({ data, loading: false }))
      .catch((error) => live && setState({ error, loading: false }));
    return () => {
      live = false;
    };
  }, [path, tick]);
  return { ...state, reload: () => setTick((x) => x + 1) };
}
