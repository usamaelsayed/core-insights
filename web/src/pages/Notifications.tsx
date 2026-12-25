import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { Async, Card, PageHead } from "../components/ui";
import { useI18n, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { currentSub, pushState, turnOff, turnOn, type PushState } from "../push";
import { useApi } from "../session";

type Row = { id: string; kind: string; title: string; body: string; link: string; createdAt: string; readAt: string | null };

/** Which kinds reach which role (the morning ones are sent by role on the server). */
const KINDS: { kind: string; key: Key; roles?: string[] }[] = [
  { kind: "approval", key: "nk_approval" },
  { kind: "result", key: "nk_result" },
  { kind: "transfer", key: "nk_transfer", roles: ["rep", "owner", "sales_manager"] },
  { kind: "plan", key: "nk_plan" },
  { kind: "cheque", key: "nk_cheque", roles: ["owner", "accountant"] },
  { kind: "stock", key: "nk_stock", roles: ["owner"] },
];

export function Notifications() {
  const { t, lang } = useI18n();
  const { companyId } = useParams();
  const res = useApi<{ unread: number; rows: Row[] }>(`/c/${companyId}/notifications`);
  // Seen once the list is on screen; the new ones stay highlighted until the page is opened again.
  useEffect(() => {
    if (res.data?.unread) api(`/c/${companyId}/notifications/read`, { body: {} }).then(() => window.dispatchEvent(new Event("ci:notices-read"))).catch(() => {});
  }, [res.data, companyId]);
  const when = (s: string) => new Date(s).toLocaleString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return (
    <>
      <PageHead title={t("notifications")} />
      <PushCard />
      <Card title={t("notificationsList")}>
        <Async q={res}>
          {(d) => d.rows.length ? (
            <div className="notice-list">
              {d.rows.map((r) => (
                <Link key={r.id} to={`../${r.link}`} className={r.readAt ? "" : "new"}>
                  <b>{r.title}</b>
                  <span>{r.body}</span>
                  <small className="muted">{when(r.createdAt)}</small>
                </Link>
              ))}
            </div>
          ) : <p className="muted">{t("noNotifications")}</p>}
        </Async>
      </Card>
    </>
  );
}

function PushCard() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const s = useApi<{ publicKey: string | null; muted: string[] }>(`/c/${companyId}/push`);
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { pushState().then(setState).catch(() => setState("unsupported")); }, []);
  const run = async (f: () => Promise<string | null>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await f();
      if (text) setMsg({ ok: true, text });
    } catch {
      setMsg({ ok: false, text: t("pushFailed") });
    } finally {
      setBusy(false);
    }
  };
  if (!s.data || !state) return null;
  const key = s.data.publicKey;
  return (
    <Card title={t("pushOnDevice")}>
      {!key ? <p className="muted">{t("pushNotReady")}</p>
        : state === "needs-install" ? <p>{t("pushNeedsInstall")}</p>
        : state === "unsupported" ? <p className="muted">{t("pushUnsupported")}</p>
        : state === "blocked" ? <p>{t("pushBlocked")}</p>
        : (
          <>
            <p>{t(state === "on" ? "pushIsOn" : "pushIsOff")}</p>
            <div className="spot-actions">
              {state === "off" && <button className="primary" disabled={busy} onClick={() => run(async () => { setState(await turnOn(companyId!, key)); return null; })}>{t("pushTurnOn")}</button>}
              {state === "on" && (
                <>
                  <button disabled={busy} onClick={() => run(async () => { await api(`/c/${companyId}/push/test`, { body: { endpoint: (await currentSub())?.endpoint } }); return t("pushTestSent"); })}>{t("pushTest")}</button>
                  <button disabled={busy} onClick={() => run(async () => { await turnOff(companyId!); setState("off"); return null; })}>{t("pushTurnOff")}</button>
                </>
              )}
            </div>
          </>
        )}
      {msg && <p className={msg.ok ? "notice" : "state error"}>{msg.text}</p>}
      <div className="notice-kinds">
        <p className="muted small">{t("pushKindsNote")}</p>
        {KINDS.filter((k) => !k.roles || k.roles.includes(role)).map((k) => (
          <label key={k.kind}>
            <input type="checkbox" disabled={busy} checked={!s.data!.muted.includes(k.kind)}
              onChange={(e) => { const muted = !e.target.checked; run(async () => { await api(`/c/${companyId}/push/mute`, { body: { kind: k.kind, muted } }); s.reload(); return null; }); }} />
            {t(k.key)}
          </label>
        ))}
      </div>
    </Card>
  );
}
