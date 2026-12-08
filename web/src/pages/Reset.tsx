import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api";
import { Loading } from "../components/ui";
import { useI18n } from "../i18n";
import { useSession } from "../session";
import { AuthFrame } from "./Login";

// Choosing a new password from the one-time link the owner sent.
// The token is in the URL fragment (#…) so it never reaches server logs.
export function Reset() {
  const { t } = useI18n();
  const { refresh } = useSession();
  const nav = useNavigate();
  const token = window.location.hash.slice(1);
  const [who, setWho] = useState<{ fullName: string; login: string } | null | undefined>(undefined);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return setWho(null);
    api<{ fullName: string; login: string }>(`/auth/reset/${encodeURIComponent(token)}`).then(setWho, () => setWho(null));
  }, [token]);

  if (who === undefined) return <Loading />;
  if (who === null)
    return (
      <AuthFrame>
        <div className="form-error">{t("resetInvalid")}</div>
        <Link to="/login">{t("login")}</Link>
      </AuthFrame>
    );

  async function save(e: FormEvent) {
    e.preventDefault();
    if (password !== again) return setErr(t("passwordsDiffer"));
    setBusy(true);
    setErr("");
    try {
      const res = await api<{ companyId: string }>("/auth/reset", { body: { token, password } });
      history.replaceState(null, "", "/reset"); // the link is used up; drop it from the address bar
      await refresh();
      nav(`/c/${res.companyId}/home`, { replace: true });
    } catch (e) {
      const b = e instanceof ApiError ? e.body : null;
      setErr(b?.fields ? t("passwordRule") : b?.error === "invalid_or_expired" ? t("resetInvalid") : t("genericError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <h1>{t("setNewPassword")}</h1>
      <p className="lead">
        {who.fullName}
        <br />
        <span className="muted" dir="ltr">{who.login}</span>
      </p>
      <form onSubmit={save} className="form">
        <label>
          {t("newPassword")}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} maxLength={200} autoComplete="new-password" dir="ltr" required autoFocus />
        </label>
        <label>
          {t("repeatPassword")}
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} minLength={10} maxLength={200} autoComplete="new-password" dir="ltr" required />
        </label>
        <p className="muted small">{t("passwordRule")}</p>
        {err && <div className="form-error">{err}</div>}
        <button className="primary" disabled={busy}>{busy ? t("loading") : t("savePassword")}</button>
      </form>
    </AuthFrame>
  );
}
