import { useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date } from "../format";
import { roleKey, useI18n } from "../i18n";
import { useApi, useSession } from "../session";

type Member = { userId: string; fullName: string; email: string | null; phone: string | null; role: string; repId: string | null; repName: string | null; active: number; joinedAt: string };
type Invite = { id: string; email: string | null; phone: string | null; role: string; expiresAt: string; expired: number; invitedBy: string };
type Rep = { id: string; code: string; name: string; active: number };

const ROLES = ["owner", "accountant", "sales_manager", "rep", "warehouse", "viewer"];

const errText = (e: unknown, fallback: string) => {
  const b = e instanceof ApiError ? e.body : null;
  return b?.fields ? Object.values(b.fields).join(" · ") : b?.message ?? fallback;
};

export function Team() {
  const { t } = useI18n();
  const { me } = useSession();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const members = useApi<Member[]>(`${base}/members`);
  const invites = useApi<Invite[]>(`${base}/invitations`);
  const reps = useApi<Rep[]>(`${base}/reps`);
  const [err, setErr] = useState("");

  async function update(m: Member, change: Record<string, unknown>) {
    setErr("");
    try {
      await api(`${base}/members/${m.userId}`, { method: "PATCH", body: change });
      members.reload();
    } catch (e) {
      setErr(errText(e, t("genericError")));
    }
  }
  const [reset, setReset] = useState<{ name: string; url: string; copied?: boolean } | null>(null);
  async function resetLink(m: Member) {
    setErr("");
    setReset(null);
    try {
      const res = await api<{ resetUrl: string }>(`${base}/members/${m.userId}/reset-link`, { body: {} });
      setReset({ name: m.fullName, url: res.resetUrl });
    } catch (e) {
      const d = e instanceof ApiError ? e.body?.detail : null;
      setErr(d === "other_company" ? t("resetOtherCompany") : errText(e, t("genericError")));
    }
  }
  async function revoke(id: string) {
    await api(`${base}/invitations/${id}`, { method: "DELETE", body: {} }).catch((e) => setErr(errText(e, t("genericError"))));
    invites.reload();
  }

  return (
    <>
      <PageHead title={t("team")} />
      {err && <div className="form-error">{err}</div>}
      <InviteForm base={base} reps={reps.data ?? []} onDone={invites.reload} />
      <Card title={t("members")}>
        <Async q={members}>
          {(rows) => (
            <Table rows={rows.map((r) => ({ ...r, id: r.userId }))} cols={[
              { key: "fullName", label: t("name"), className: "strong", render: (m) => <>{m.fullName}{m.userId === me?.user.id && <span className="muted"> ({t("you")})</span>}</> },
              { key: "login", label: t("loginField"), render: (m) => <span dir="ltr">{m.email ?? m.phone}</span> },
              { key: "role", label: t("role"), render: (m) => <MemberRole m={m} reps={reps.data ?? []} onSave={(c) => update(m, c)} /> },
              { key: "joinedAt", label: t("date"), render: (m) => date(m.joinedAt) },
              { key: "active", label: t("status"), render: (m) => <Badge value={m.active ? "active" : "inactive"} /> },
              { key: "x", label: "", render: (m) => (
                <span className="row-actions">
                  {m.active ? <button className="small" onClick={() => resetLink(m)}>{t("resetPassword")}</button> : null}
                  {m.userId === me?.user.id ? null : (
                    <button className="small" onClick={() => update(m, { active: !m.active })}>{m.active ? t("deactivate") : t("activate")}</button>
                  )}
                </span>
              ) },
            ]} />
          )}
        </Async>
        {reset && (
          <div className="invite-link">
            <div className="muted">{t("resetLinkFor")} <b>{reset.name}</b> · {t("resetLinkHint")}</div>
            <div className="copyrow">
              <input readOnly value={reset.url} dir="ltr" onFocus={(e) => e.target.select()} />
              <button onClick={() => navigator.clipboard.writeText(reset.url).then(() => setReset({ ...reset, copied: true }))}>{reset.copied ? t("copied") : t("copy")}</button>
              <a className="button" href={`https://wa.me/?text=${encodeURIComponent(`${t("resetWhatsapp")}\n${reset.url}`)}`} target="_blank" rel="noreferrer">{t("sendWhatsapp")}</a>
            </div>
          </div>
        )}
      </Card>
      <Card title={t("pendingInvites")}>
        <Async q={invites}>
          {(rows) => (
            <Table rows={rows} cols={[
              { key: "login", label: t("loginField"), render: (i) => <span dir="ltr">{i.email ?? i.phone}</span> },
              { key: "role", label: t("role"), render: (i) => t(roleKey(i.role)) },
              { key: "invitedBy", label: t("invitedBy") },
              { key: "expiresAt", label: t("expires"), render: (i) => i.expired ? <Badge value="expired" /> : date(i.expiresAt) },
              { key: "x", label: "", render: (i) => <button className="small" onClick={() => revoke(i.id)}>{t("revoke")}</button> },
            ]} />
          )}
        </Async>
      </Card>
    </>
  );
}

/** Role picker; choosing "rep" also asks which rep the login belongs to. */
function MemberRole({ m, reps, onSave }: { m: Member; reps: Rep[]; onSave: (c: Record<string, unknown>) => void }) {
  const { t } = useI18n();
  const [role, setRole] = useState(m.role);
  const [repId, setRepId] = useState(m.repId ?? "");
  const dirty = role !== m.role || (role === "rep" && repId !== (m.repId ?? ""));
  return (
    <div className="role-edit" onClick={(e) => e.stopPropagation()}>
      <select value={role} disabled={!m.active} onChange={(e) => setRole(e.target.value)}>
        {ROLES.map((r) => <option key={r} value={r}>{t(roleKey(r))}</option>)}
      </select>
      {role === "rep" && (
        <select value={repId} disabled={!m.active} onChange={(e) => setRepId(e.target.value)}>
          <option value="">{t("pickRep")}</option>
          {reps.filter((r) => r.active || r.id === m.repId).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      )}
      {dirty && (
        <button className="small primary" disabled={role === "rep" && !repId}
          onClick={() => onSave(role === "rep" ? { role, repId } : { role })}>{t("save")}</button>
      )}
    </div>
  );
}

function InviteForm({ base, reps, onDone }: { base: string; reps: Rep[]; onDone: () => void }) {
  const { t } = useI18n();
  const [login, setLogin] = useState("");
  const [role, setRole] = useState("viewer");
  const [repId, setRepId] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setLink("");
    try {
      const res = await api<{ inviteUrl: string }>(`${base}/invitations`, { body: { login, role, repId: role === "rep" ? repId : null } });
      setLink(res.inviteUrl);
      setCopied(false);
      setLogin("");
      onDone();
    } catch (e) {
      setErr(errText(e, t("genericError")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t("invite")}>
      <form className="inline-form" onSubmit={submit}>
        <input placeholder={t("loginField")} value={login} onChange={(e) => setLogin(e.target.value)} dir="ltr" required />
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          {ROLES.map((r) => <option key={r} value={r}>{t(roleKey(r))}</option>)}
        </select>
        {role === "rep" && (
          <select value={repId} onChange={(e) => setRepId(e.target.value)} required>
            <option value="">{t("pickRep")}</option>
            {reps.filter((r) => r.active).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        )}
        <button className="primary" disabled={busy}>{t("sendInvite")}</button>
      </form>
      {err && <div className="form-error">{err}</div>}
      {link && (
        <div className="invite-link">
          <div className="muted">{t("inviteLink")}</div>
          <div className="copyrow">
            <input readOnly value={link} dir="ltr" onFocus={(e) => e.target.select()} />
            <button onClick={() => navigator.clipboard.writeText(link).then(() => setCopied(true))}>{copied ? t("copied") : t("copy")}</button>
          </div>
        </div>
      )}
    </Card>
  );
}
