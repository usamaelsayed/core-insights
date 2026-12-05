import { useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useI18n } from "../i18n";
import { Logo } from "../Layout";
import { useSession } from "../session";

export function AuthFrame({ children }: { children: React.ReactNode }) {
  const { t, lang, setLang } = useI18n();
  return (
    <div className="auth">
      <button className="lang auth-lang" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>{t("language")}</button>
      <div className="auth-card">
        <div className="auth-brand"><Logo /><span>{t("appName")}</span></div>
        {children}
      </div>
    </div>
  );
}

export function Login() {
  const { t } = useI18n();
  const { me, refresh } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const next = params.get("next");
  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";

  if (me) return <Navigate to={safeNext} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      await api("/auth/login", { body: { login, password } });
      await refresh();
      nav(safeNext, { replace: true });
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 429 ? t("locked") : e instanceof ApiError && e.status === 401 ? t("badLogin") : t("genericError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <h1>{t("login")}</h1>
      <form onSubmit={submit} className="form">
        <label>
          {t("loginField")}
          <input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" dir="ltr" required autoFocus />
        </label>
        <label>
          {t("password")}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" dir="ltr" required />
        </label>
        {err && <div className="form-error">{err}</div>}
        <button className="primary" disabled={busy}>{busy ? t("loading") : t("signIn")}</button>
      </form>
    </AuthFrame>
  );
}
