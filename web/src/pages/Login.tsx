import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useI18n } from "../i18n";
import { Logo } from "../Layout";
import { useSession } from "../session";

type Brand = { name?: string; nameAr?: string; color?: string | null; logo?: string | null; apk?: string };

// Offer the Android app only on an Android phone that is not already inside the app.
const offerAndroidApp = () =>
  /android/i.test(navigator.userAgent) && !window.matchMedia("(display-mode: standalone)").matches && !document.referrer.startsWith("android-app://");

export function AuthFrame({ children }: { children: React.ReactNode }) {
  const { t, lang, setLang } = useI18n();
  // On a company's own domain (white label) the sign-in page carries its name and logo.
  const [brand, setBrand] = useState<Brand>({});
  useEffect(() => {
    api<Brand>("/brand").then(setBrand).catch(() => setBrand({}));
  }, []);
  const name = brand.name || t("appName");
  useEffect(() => {
    document.title = name;
  }, [name]);
  return (
    <div className="auth" style={brand.color ? ({ "--brand": brand.color, "--brand-2": brand.color } as React.CSSProperties) : undefined}>
      <button className="lang auth-lang" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>{t("language")}</button>
      <div className="auth-card">
        <div className="auth-brand">{brand.logo ? <img className="logo" src={brand.logo} alt="" /> : <Logo />}<span>{name}</span></div>
        {children}
        {brand.apk && offerAndroidApp() && (
          <a className="button apk-link" href={brand.apk} download>{t("getAndroidApp")}</a>
        )}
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
  // Only same-site paths: no "//host", no backslashes or control characters (browsers read "/\host" as another site).
  const safeNext = next && /^\/(?![/\\])[^\\\s]*$/.test(next) ? next : "/";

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
