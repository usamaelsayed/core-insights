import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { Card, PageHead } from "../components/ui";
import { useI18n } from "../i18n";
import { useSession } from "../session";

// The signed-in person changes their own password (any role, reps included).
export function Account() {
  const { t } = useI18n();
  const { me } = useSession();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    if (password !== again) return setErr(t("passwordsDiffer"));
    setBusy(true);
    setErr("");
    try {
      await api("/auth/password", { body: { current, password } });
      setCurrent("");
      setPassword("");
      setAgain("");
      setDone(true);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      const b = e instanceof ApiError ? e.body : null;
      setErr(
        status === 429 ? t("locked")
        : b?.error === "wrong_password" ? t("wrongCurrentPassword")
        : b?.fields?.password === "Same as the current password" ? t("samePassword")
        : b?.fields ? t("passwordRule")
        : t("genericError"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title={t("changePassword")} />
      <Card title={me?.user.fullName}>
        <p className="muted"><span dir="ltr">{me?.user.email ?? me?.user.phone}</span></p>
        <form onSubmit={save} className="form" style={{ maxWidth: 420 }}>
          <label>
            {t("currentPassword")}
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" dir="ltr" required />
          </label>
          <label>
            {t("newPasswordLabel")}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} maxLength={200} autoComplete="new-password" dir="ltr" required />
          </label>
          <label>
            {t("repeatPassword")}
            <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} minLength={10} maxLength={200} autoComplete="new-password" dir="ltr" required />
          </label>
          <p className="muted small">{t("passwordRule")} {t("otherDevicesOut")}</p>
          {err && <div className="form-error">{err}</div>}
          {done && <div className="form-ok">{t("passwordChanged")}</div>}
          <button className="primary" disabled={busy}>{busy ? t("loading") : t("changePassword")}</button>
        </form>
      </Card>
    </>
  );
}
