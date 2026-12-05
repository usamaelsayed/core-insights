import { useState } from "react";
import { api, ApiError } from "../api";
import { useFieldError } from "../components/form";
import { Async, Card } from "../components/ui";
import { useI18n } from "../i18n";
import { useApi, useSession } from "../session";

type Brand = { name: string | null; color: string | null; logo: string | null; domains: { host: string }[] };

const DEFAULT_COLOR = "#0f5f5c";

/** Shrinks a picked image to at most 256 px and returns it as a PNG data URL. */
function readLogo(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 256 / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
    img.src = url;
  });
}

/** White label: the name, colour, logo and domains the company's people see. Owner only. */
export function Branding({ base }: { base: string }) {
  const { t } = useI18n();
  const errText = useFieldError();
  const { refresh } = useSession();
  const q = useApi<Brand>(`${base}/branding`);
  const [draft, setDraft] = useState<{ name: string; color: string; logo: string | null } | null>(null);
  const [host, setHost] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const fail = (e: unknown) => setErr(e instanceof ApiError ? errText((Object.values(e.body?.fields ?? {})[0] as string) ?? e.message) : t("genericError"));

  async function save(b: Brand) {
    const d = draft ?? { name: b.name ?? "", color: b.color ?? DEFAULT_COLOR, logo: b.logo };
    setBusy(true);
    setErr("");
    try {
      await api(`${base}/branding`, { method: "PATCH", body: { name: d.name, color: d.color === DEFAULT_COLOR && !b.color ? null : d.color, logo: d.logo } });
      setDraft(null);
      q.reload();
      refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function addDomain() {
    setErr("");
    try {
      await api(`${base}/domains`, { body: { host } });
      setHost("");
      q.reload();
    } catch (e) {
      fail(e);
    }
  }

  return (
    <Card title={t("branding")}>
      <Async q={q}>
        {(b) => {
          const d = draft ?? { name: b.name ?? "", color: b.color ?? DEFAULT_COLOR, logo: b.logo };
          return (
            <>
              <p className="muted small">{t("brandHint")}</p>
              <div className="brand-form">
                <label>{t("brandName")}<input value={d.name} maxLength={60} placeholder={t("appName")} onChange={(e) => setDraft({ ...d, name: e.target.value })} /></label>
                <label>{t("brandColor")}<input type="color" value={d.color} onChange={(e) => setDraft({ ...d, color: e.target.value })} /></label>
                <div className="brand-logo">
                  <span>{t("brandLogo")}</span>
                  <div className="brand-logo-row">
                    {d.logo ? <img src={d.logo} alt="" /> : <span className="muted">—</span>}
                    <label className="button small">
                      {t("uploadLogo")}
                      <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async (e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) try { setDraft({ ...d, logo: await readLogo(f) }); } catch { setErr(t("err_invalid")); }
                      }} />
                    </label>
                    {d.logo && <button className="small" onClick={() => setDraft({ ...d, logo: null })}>{t("removeLogo")}</button>}
                  </div>
                </div>
                <div className="brand-preview" style={{ background: d.color }}>
                  {d.logo && <img src={d.logo} alt="" />}
                  <span>{d.name || t("appName")}</span>
                </div>
              </div>
              <div className="actions">
                <button className="primary" disabled={busy || !draft} onClick={() => save(b)}>{t("saveChanges")}</button>
                {draft && <button onClick={() => setDraft(null)}>{t("cancel")}</button>}
              </div>

              <h3 className="sub-head">{t("domains")}</h3>
              <p className="muted small">{t("domainHint")}</p>
              {b.domains.length > 0 && (
                <ul className="domain-list">
                  {b.domains.map((x) => (
                    <li key={x.host}>
                      <span dir="ltr">{x.host}</span>
                      <button className="small" onClick={async () => { try { await api(`${base}/domains/${encodeURIComponent(x.host)}`, { method: "DELETE", body: {} }); q.reload(); } catch (e) { fail(e); } }}>{t("remove")}</button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="inline-form">
                <input dir="ltr" value={host} placeholder="erp.company.com" onChange={(e) => setHost(e.target.value)} />
                <button disabled={!host.trim()} onClick={addDomain}>{t("addDomain")}</button>
              </div>
              {err && <div className="field-error">{err}</div>}
            </>
          );
        }}
      </Async>
    </Card>
  );
}
