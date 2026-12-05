import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api";
import { Loading } from "../components/ui";
import { roleKey, useI18n } from "../i18n";
import { useSession } from "../session";
import { AuthFrame } from "./Login";

type Preview = { company: { nameAr: string; nameEn: string }; role: string; login: string; accountExists: boolean };

// The token is in the URL fragment (#…) so it never reaches server logs.
export function Invite() {
  const { t, lang } = useI18n();
  const { me, refresh } = useSession();
  const nav = useNavigate();
  const token = window.location.hash.slice(1);
  const [preview, setPreview] = useState<Preview | null | undefined>(undefined);
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return setPreview(null);
    api<Preview>(`/auth/invite/${encodeURIComponent(token)}`).then(setPreview, () => setPreview(null));
  }, [token]);

  if (preview === undefined || me === undefined) return <Loading />;
  if (preview === null)
    return (
      <AuthFrame>
        <div className="form-error">{t("inviteInvalid")}</div>
        <Link to="/login">{t("login")}</Link>
      </AuthFrame>
    );

  const mustSignIn = preview.accountExists && !me;

  async function accept(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const res = await api<{ company: { id: string } }>("/auth/accept-invite", {
        body: preview!.accountExists ? { token } : { token, fullName, password },
      });
      await refresh();
      nav(`/c/${res.company.id}/dashboard`, { replace: true });
    } catch (e) {
      const b = e instanceof ApiError ? e.body : null;
      setErr(b?.fields ? Object.values(b.fields).join(" · ") : b?.message ?? t("genericError"));
    } finally {
      setBusy(false);
    }
  }

  
  return (
    <AuthFrame>
      <h1>{t("acceptInvite")}</h1>
      <p className="lead">
        {t("invitedTo")} <b>{lang === "ar" ? preview.company.nameAr : preview.company.nameEn}</b> {t("as")} <b>{t(roleKey(preview.role))}</b>
        <br />
        <span className="muted" dir="ltr">{preview.login}</span>
      </p>
      {mustSignIn ? (
        <>
          <p>{t("signInFirst")}</p>
          <Link className="button primary" to={`/login?next=${encodeURIComponent("/invite")}`} onClick={() => sessionStorage.setItem("ci_invite", token)}>
            {t("signIn")}
          </Link>
        </>
      ) : (
        <form onSubmit={accept} className="form">
          {!preview.accountExists && (
            <>
              <label>
                {t("fullName")}
                <input value={fullName} onChange={(e) => setFullName(e.target.value)} required autoFocus />
              </label>
              <label>
                {t("newPassword")}
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} autoComplete="new-password" dir="ltr" required />
              </label>
            </>
          )}
          {err && <div className="form-error">{err}</div>}
          <button className="primary" disabled={busy}>{busy ? t("loading") : t("acceptInvite")}</button>
        </form>
      )}
    </AuthFrame>
  );
}

// After signing in from the invite page, come back with the saved token.
export function restoreInviteHash() {
  const saved = sessionStorage.getItem("ci_invite");
  if (saved && window.location.pathname === "/invite" && !window.location.hash) {
    sessionStorage.removeItem("ci_invite");
    window.location.hash = saved;
  }
}
restoreInviteHash();
