import { useState } from "react";
import { api, ApiError } from "../api";
import { useFieldError } from "../components/form";
import { Async, Card } from "../components/ui";
import { useI18n } from "../i18n";
import type { PrintAssets } from "../print";
import { useApi } from "../session";

const load = (file: File) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
    img.src = url;
  });

/**
 * A scanned or photographed stamp, ready to print over a page: the paper turns
 * transparent, only the ink stays (coloured ink, or dark ink for a black stamp),
 * cut to the ink and at most 700 px wide.
 */
async function readStamp(file: File) {
  const img = await load(file);
  const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const g = cv.getContext("2d")!;
  g.drawImage(img, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h);
  const d = px.data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], gr = d[i + 1], b = d[i + 2];
    const max = Math.max(r, gr, b), min = Math.min(r, gr, b);
    const lum = 0.3 * r + 0.59 * gr + 0.11 * b;
    const sat = max ? (max - min) / max : 0;
    // Ink: clearly coloured, or dark. Light grey (paper, scanner marks) goes.
    const ink = sat > 0.28 ? Math.min(1, (235 - lum) / 90 + sat) : lum < 95 ? 1 : 0;
    const a = Math.max(0, Math.min(255, Math.round(ink * 255)));
    d[i + 3] = a;
    if (a > 60) {
      const p = i / 4, x = p % w, y = (p - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) throw new Error("empty");
  g.putImageData(px, 0, 0);
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1, s2 = Math.min(1, 700 / cw);
  const out = document.createElement("canvas");
  out.width = Math.round(cw * s2); out.height = Math.round(ch * s2);
  out.getContext("2d")!.drawImage(cv, x0, y0, cw, ch, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

/** A letterhead page as a JPEG of A4 at 150 dpi (1240 × 1754), stretched to the page. */
async function readLetterhead(file: File) {
  const img = await load(file);
  const cv = document.createElement("canvas");
  cv.width = 1240; cv.height = 1754;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, cv.width, cv.height);
  g.drawImage(img, 0, 0, cv.width, cv.height);
  let q = 0.85, url = cv.toDataURL("image/jpeg", q);
  while (url.length > 1_500_000 && q > 0.4) url = cv.toDataURL("image/jpeg", (q -= 0.1));
  return { url, ratio: img.height / img.width };
}

/** Settings › Company: the stamp and the letterhead for printouts. Owner only. */
export function PrintSettings({ base }: { base: string }) {
  const { t } = useI18n();
  const errText = useFieldError();
  const q = useApi<PrintAssets>(`${base}/print-assets`);
  const [draft, setDraft] = useState<PrintAssets | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Card title={t("printSetup")}>
      <Async q={q}>
        {(saved) => {
          const d = draft ?? saved;
          const set = (x: Partial<PrintAssets>) => { setMsg(null); setDraft({ ...d, ...x }); };
          const pick = (accept: string, run: (f: File) => Promise<void>) => (
            <input type="file" accept={accept} hidden onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) try { await run(f); } catch { setMsg({ ok: false, text: t("printBadImage") }); }
            }} />
          );
          const save = async () => {
            setBusy(true);
            try {
              const body: Record<string, unknown> = { topMm: d.topMm, bottomMm: d.bottomMm };
              if (d.stamp !== saved.stamp) body.stamp = d.stamp;
              if (d.letterhead !== saved.letterhead) body.letterhead = d.letterhead;
              await api(`${base}/print-assets`, { method: "PATCH", body });
              setDraft(null);
              setMsg({ ok: true, text: t("printSavedNote") });
              q.reload();
              window.dispatchEvent(new Event("ci:print-assets"));
            } catch (e) {
              setMsg({ ok: false, text: e instanceof ApiError ? errText((Object.values(e.body?.fields ?? {})[0] as string) ?? e.message) : t("genericError") });
            } finally {
              setBusy(false);
            }
          };
          return (
            <>
              <p className="muted small">{t("printSetupHint")}</p>
              <div className="print-setup">
                <section>
                  <h3 className="sub-head">{t("stamp")}</h3>
                  <div className="stamp-preview">{d.stamp ? <img src={d.stamp} alt="" /> : <span className="muted">{t("noStamp")}</span>}</div>
                  <div className="actions">
                    <label className="button small">{d.stamp ? t("replace") : t("upload")}{pick("image/png,image/jpeg,image/webp", async (f) => set({ stamp: await readStamp(f) }))}</label>
                    {d.stamp && <button className="small" onClick={() => set({ stamp: null })}>{t("remove")}</button>}
                  </div>
                  <p className="muted small">{t("stampHint")}</p>
                </section>
                <section>
                  <h3 className="sub-head">{t("letterhead")}</h3>
                  <div className="lh-preview">
                    {d.letterhead ? (
                      <>
                        <img src={d.letterhead} alt="" />
                        <i className="lh-zone top" style={{ height: `${(d.topMm / 297) * 100}%` }} />
                        <i className="lh-zone bottom" style={{ height: `${(d.bottomMm / 297) * 100}%` }} />
                      </>
                    ) : <span className="muted">{t("noLetterhead")}</span>}
                  </div>
                  <div className="actions">
                    <label className="button small">{d.letterhead ? t("replace") : t("upload")}{pick("image/png,image/jpeg,image/webp", async (f) => {
                      const r = await readLetterhead(f);
                      set({ letterhead: r.url });
                      if (Math.abs(r.ratio - 297 / 210) > 0.08) setMsg({ ok: false, text: t("letterheadNotA4") });
                    })}</label>
                    {d.letterhead && <button className="small" onClick={() => set({ letterhead: null })}>{t("remove")}</button>}
                  </div>
                  {d.letterhead && (
                    <div className="lh-margins">
                      <label>{t("lhTop")} <input type="number" min={0} max={120} dir="ltr" value={d.topMm} onChange={(e) => set({ topMm: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })} /> mm</label>
                      <label>{t("lhBottom")} <input type="number" min={0} max={120} dir="ltr" value={d.bottomMm} onChange={(e) => set({ bottomMm: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })} /> mm</label>
                    </div>
                  )}
                  <p className="muted small">{t("letterheadHint")}</p>
                </section>
              </div>
              {msg && <p className={msg.ok ? "notice" : "state error"}>{msg.text}</p>}
              <div className="actions">
                <button className="primary" disabled={busy || !draft} onClick={save}>{t("saveChanges")}</button>
                {draft && <button onClick={() => { setDraft(null); setMsg(null); }}>{t("cancel")}</button>}
              </div>
            </>
          );
        }}
      </Async>
    </Card>
  );
}
