import { useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { Badge, Card, Table } from "../components/ui";
import { n } from "../format";
import { useI18n, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { ClassTag } from "./Crm";

/** The CSV columns, in the template's order. Either header (Arabic or English) is accepted. */
export const COLS: { key: string; ar: string; en: string; label: Key; required?: boolean }[] = [
  { key: "name", ar: "اسم الطبيب", en: "name", label: "doctorName", required: true },
  { key: "specialty", ar: "التخصص", en: "specialty", label: "specialty", required: true },
  { key: "area", ar: "المنطقة", en: "area", label: "area", required: true },
  { key: "potential", ar: "الإمكانية", en: "potential", label: "potential", required: true },
  { key: "loyalty", ar: "الولاء", en: "loyalty", label: "loyalty", required: true },
  { key: "phone", ar: "الموبايل", en: "phone", label: "phone" },
  { key: "place", ar: "العيادة", en: "clinic", label: "clinic" },
  { key: "address", ar: "العنوان", en: "address", label: "address" },
  { key: "place2", ar: "مكان تاني", en: "second place", label: "secondPlace" },
  { key: "address2", ar: "عنوان المكان التاني", en: "second address", label: "address2" },
  { key: "bestTime", ar: "أنسب وقت", en: "best time", label: "bestVisitTime" },
  { key: "note", ar: "ملاحظة", en: "note", label: "note" },
];
export const norm = (s: string) => s.replace(/^﻿/, "").trim().toLowerCase().replace(/[_\s]+/g, " ");
export const HEADER = new Map<string, string>();
for (const c of COLS) for (const h of [c.ar, c.en, c.key]) HEADER.set(norm(h), c.key);
HEADER.set("العيادة / المستشفى", "place");
HEADER.set(norm("أنسب وقت للزيارة"), "bestTime");
HEADER.set("mobile", "phone");
HEADER.set("class", "potential");

/** Split CSV text into rows (quotes, commas or semicolons or tabs, CRLF). */
function parseCsv(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Excel saves "CSV UTF-8" or, by default on Arabic Windows, Windows-1256. */
async function readText(file: File) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1256").decode(buf);
  }
}

const csvCell = (s: string) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

type Preview = {
  total: number; ok: number; errors: number; duplicates: number;
  rows: { line: number; name: string; area: string; status: "ok" | "error" | "duplicate"; errors: Record<string, string>; specialty: string | null; potential: string | null; loyalty: string | null; phone: string | null }[];
};
type Sent = { line: number } & Record<string, string | number>;

const FIELD_LABEL: Record<string, Key> = {
  name: "doctorName", specialty: "specialty", brickId: "area", potential: "potential", loyalty: "loyalty", phone: "phone",
  place: "clinic", address: "address", place2: "secondPlace", address2: "address2", bestTime: "bestVisitTime", note: "note",
};
const ERROR_LABEL: Record<string, Key> = { required: "imp_required", too_long: "imp_tooLong", invalid_choice: "imp_badChoice", unknown_area: "imp_unknownArea", invalid: "imp_badChoice" };

/** Doctors › Upload a list: template, reference values, preview, then add. */
export function DoctorImport({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const { t, lang } = useI18n();
  const { companyId } = useParams();
  const company = useCompany();
  const settings = useApi<{ specialties: string[] }>(`/c/${companyId}/crm/settings`);
  const bricks = useApi<{ id: string; code: string; territory: string }[]>(`/c/${companyId}/crm/bricks`);
  const [fileName, setFileName] = useState("");
  const [sent, setSent] = useState<Sent[] | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  function downloadTemplate() {
    const ar = lang === "ar";
    const head = COLS.map((c) => (ar ? c.ar : c.en));
    const ex = [
      ar ? "د. أحمد محمد" : "Dr. Ahmed Mohamed",
      settings.data?.specialties[0] ?? (ar ? "باطنة" : "Internal medicine"),
      bricks.data?.[0]?.code ?? "AREA-1",
      "A",
      ar ? "يكتب" : "writer",
      "01000000000",
      ar ? "عيادة الشفاء" : "El Shefaa clinic",
      ar ? "شارع الجمهورية" : "El Gomhoreya St.",
      "", "",
      ar ? "بعد ٦ مساءً" : "after 6 pm",
      "",
    ];
    const text = "﻿" + [head, ex].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    a.download = "doctors-template.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function check(rows: Sent[]) {
    setBusy(true);
    setErr("");
    try {
      setPreview(await api<Preview>(`/c/${companyId}/crm/doctors/import`, { body: { rows, confirm: false } }));
    } catch (e) {
      const code = e instanceof ApiError ? e.body?.fields?.rows : null;
      setErr(code === "too_many" ? t("imp_tooMany") : t("genericError"));
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file: File | undefined) {
    setPreview(null);
    setSent(null);
    setErr("");
    if (!file) return;
    setFileName(file.name);
    const grid = parseCsv(await readText(file)).filter((r) => r.some((c) => c.trim()));
    if (grid.length < 2) return setErr(t("imp_empty"));
    const keys = grid[0].map((h) => HEADER.get(norm(h)) ?? null);
    const missing = COLS.filter((c) => c.required && !keys.includes(c.key));
    if (missing.length) return setErr(`${t("imp_missingCols")}: ${missing.map((c) => (lang === "ar" ? c.ar : c.en)).join("، ")}`);
    // Line numbers as Excel shows them (the header is line 1).
    const rows: Sent[] = [];
    grid.slice(1).forEach((r, i) => {
      const o: Sent = { line: i + 2 };
      keys.forEach((k, j) => { if (k && r[j] != null) o[k] = r[j]; });
      rows.push(o);
    });
    setSent(rows);
    check(rows);
  }

  async function confirm() {
    if (!sent) return;
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ added: number; status: string }>(`/c/${companyId}/crm/doctors/import`, { body: { rows: sent, confirm: true } });
      onDone(`${t(r.status === "pending" ? "imp_sentForApproval" : "imp_added")}: ${n(r.added)}`);
    } catch {
      setErr(t("genericError"));
      setBusy(false);
    }
  }

  const problem = (r: Preview["rows"][number]) =>
    r.status === "duplicate"
      ? t("imp_duplicate")
      : Object.entries(r.errors).map(([f, e]) => `${t(FIELD_LABEL[f] ?? "note")}: ${t(ERROR_LABEL[e] ?? "imp_badChoice")}`).join(" · ");

  return (
    <Card title={t("imp_title")} extra={<button className="small" onClick={onClose}>{t("close")}</button>}>
      {!preview && (
        <div className="import-steps">
          <ol className="import-help">
            <li>{t("imp_step1")} <button type="button" className="link" onClick={downloadTemplate}>{t("imp_download")}</button></li>
            <li>{t("imp_step2")}</li>
            <li>{t("imp_step3")}</li>
          </ol>
          <details className="import-ref">
            <summary>{t("imp_allowed")}</summary>
            <dl className="facts">
              <div><dt>{t("area")}</dt><dd>{bricks.data?.map((b) => b.code).join("، ") || "—"}</dd></div>
              <div><dt>{t("specialty")}</dt><dd>{settings.data?.specialties.length ? settings.data.specialties.join("، ") : t("imp_anySpecialty")}</dd></div>
              <div><dt>{t("potential")}</dt><dd>A، B، C</dd></div>
              <div><dt>{t("loyalty")}</dt><dd>يكتب / writer، تجربة / trial، لا يكتب / non</dd></div>
            </dl>
            <p className="muted small">{t("imp_required5")}</p>
          </details>
          <label className="button primary file-pick">
            {t("imp_choose")}
            <input type="file" accept=".csv,text/csv" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} hidden />
          </label>
          {company.role !== "owner" && <p className="muted small">{t("doctorNeedsApproval")}</p>}
        </div>
      )}
      {busy && !preview && <p className="muted">{t("loading")}</p>}
      {err && <div className="form-error">{err}</div>}
      {preview && (
        <>
          <p className="muted small">{fileName}</p>
          <div className="kpis compact">
            <div className="kpi"><div className="kpi-label">{t("imp_rows")}</div><div className="kpi-value num">{n(preview.total)}</div></div>
            <div className="kpi good"><div className="kpi-label">{t("imp_ready")}</div><div className="kpi-value num">{n(preview.ok)}</div></div>
            <div className="kpi warn"><div className="kpi-label">{t("imp_dups")}</div><div className="kpi-value num">{n(preview.duplicates)}</div></div>
            <div className="kpi bad"><div className="kpi-label">{t("imp_errors")}</div><div className="kpi-value num">{n(preview.errors)}</div></div>
          </div>
          {preview.ok < preview.total && <p className="notice warn">{t("imp_skipNote")}</p>}
          <Table
            rows={[...preview.rows].sort((a, b) => (a.status === "ok" ? 1 : 0) - (b.status === "ok" ? 1 : 0) || a.line - b.line)}
            cols={[
              { key: "line", label: t("imp_line"), num: true },
              { key: "name", label: t("doctorName"), className: "strong", render: (r) => r.name || "—" },
              { key: "area", label: t("area"), render: (r) => r.area || "—" },
              { key: "specialty", label: t("specialty"), render: (r) => r.specialty ?? "—" },
              { key: "cls", label: t("doctorClass"), render: (r) => <ClassTag p={r.potential} l={r.loyalty} /> },
              { key: "status", label: t("status"), render: (r) => <Badge value={r.status === "ok" ? "approved" : r.status === "duplicate" ? "pending" : "rejected"} label={t(r.status === "ok" ? "imp_ok" : r.status === "duplicate" ? "imp_dup" : "imp_error")} /> },
              { key: "problem", label: t("imp_problem"), render: (r) => <span className="bad-text small">{problem(r)}</span> },
            ]}
          />
          <div className="entry-actions import-actions">
            <button onClick={() => { setPreview(null); setSent(null); }} disabled={busy}>{t("imp_another")}</button>
            <button className="primary" disabled={busy || !preview.ok} onClick={confirm}>{`${t("imp_confirm")} (${n(preview.ok)})`}</button>
          </div>
        </>
      )}
    </Card>
  );
}
