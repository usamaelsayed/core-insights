import { useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { EntityForm, useFieldError, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table, type Col } from "../components/ui";
import { date, egp, n, today } from "../format";
import { useI18n, useLabel, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { ask } from "../components/dialog";
import { DateInput } from "../components/DateInput";

type Req = {
  id: string; kind: "leave" | "allowance" | "advance"; sub: string | null; date: string; toDate: string | null; days: number | null;
  amount: number | null; status: string; note: string | null; employee: string; approver: string | null; approvalId: string | null; paidOn?: string | null;
};
type PayRow = {
  id: string; code: string; fullName: string; jobTitle: string | null; department: string | null; status: string; hireDate: string | null;
  basicSalary: number | null; fixedAllowances: number; insured: boolean; insurableWage: number | null; insuranceNo: string | null; taxed: boolean;
  payMethod: string; bankAccount: string | null; nationalId: string | null; birthDate: string | null; leaveAdjust: number; collectionTarget: number | null;
  repId: string | null; leave: { due: number; used: number; left: number; pending: number };
};
type Penalty = { id: string; month: string; days: number; reason: string; status: string; employee: string };
type Settings = {
  current: Record<string, any>;
  history: { validFrom: string; createdAt: string }[];
  categories: { id: string; name: string }[];
  suggested: Record<string, string | null>;
};

const KIND: Record<string, Key> = { leave: "leaveReq", allowance: "allowanceReq", advance: "advanceReq" };
const METHODS = ["cash", "vf_cash", "instapay", "bank_transfer"];
const DAYS: Key[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const thisMonth = () => today().slice(0, 7);

/** HR desk: every request, paying out, penalties, pay data and payroll settings. */
export function HrDesk() {
  const { t } = useI18n();
  const company = useCompany();
  const [tab, setTab] = useState<"requests" | "penalties" | "payData">("requests");
  return (
    <>
      <PageHead title={t("hrDesk")} />
      <div className="tabs">
        {(["requests", "penalties", "payData"] as const).map((k) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>{t(k)}</button>
        ))}
      </div>
      {tab === "requests" && <Requests />}
      {tab === "penalties" && <Penalties />}
      {tab === "payData" && <PayData />}
    </>
  );
}

function useErr() {
  const errText = useFieldError();
  const [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    try {
      await f();
    } catch (e) {
      const fields = e instanceof ApiError ? e.body?.fields : null;
      setErr(fields ? Object.values(fields).map((x) => errText(x as string)).join(" · ") : e instanceof Error ? e.message : String(e));
    }
  };
  return { err, run };
}

function Requests() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const base = `/c/${companyId}/nas`;
  const [status, setStatus] = useState("");
  const res = useApi<Req[]>(`${base}/requests${status ? `?status=${status}` : ""}`);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [payDate, setPayDate] = useState(today());
  const [method, setMethod] = useState("cash");
  const { err, run } = useErr();

  const toggle = (id: string) => setPick((s) => { const x = new Set(s); x.has(id) ? x.delete(id) : x.add(id); return x; });
  const payClaims = () => run(async () => {
    await api(`${base}/allowances/pay`, { method: "POST", body: { ids: [...pick], date: payDate, method } });
    setPick(new Set());
    res.reload();
  });
  const payAdvance = (id: string) => run(async () => {
    await api(`${base}/advances/${id}/pay`, { method: "POST", body: { date: payDate, method } });
    res.reload();
  });
  const isOwner = useCompany().role === "owner";
  const decide = (id: string, decision: "approved" | "rejected") => run(async () => {
    await api(`/c/${companyId}/approvals/${id}/decide`, { method: "POST", body: { decision } });
    res.reload();
  });
  const cancel = (r: Req) => run(async () => {
    if (!(await ask.confirm(t("confirmWithdraw"), { danger: true }))) return;
    await api(`${base}/requests/${r.kind}/${r.id}/cancel`, { method: "POST", body: {} });
    res.reload();
  });

  const cols: Col<Req>[] = [
    {
      key: "x", label: "", render: (r) => (
        <span className="row-actions">
          {r.kind === "allowance" && r.status === "approved" && <input type="checkbox" checked={pick.has(r.id)} onChange={() => toggle(r.id)} />}
          {r.kind === "advance" && r.status === "approved" && <button className="small primary" onClick={() => payAdvance(r.id)}>{t("payOut")}</button>}
          {isOwner && r.status === "pending" && r.approvalId && <button className="small primary" onClick={() => decide(r.approvalId!, "approved")}>{t("approve")}</button>}
          {isOwner && r.status === "pending" && r.approvalId && <button className="small" onClick={() => decide(r.approvalId!, "rejected")}>{t("reject")}</button>}
          {(r.status === "pending" || (r.kind === "leave" && r.status === "approved")) && <button className="small" onClick={() => cancel(r)}>{t("withdraw")}</button>}
        </span>
      ),
    },
    { key: "date", label: t("date"), render: (r) => date(r.date) + (r.toDate && r.toDate !== r.date ? ` → ${date(r.toDate)}` : "") },
    { key: "employee", label: t("employee"), className: "strong" },
    { key: "kind", label: t("type"), render: (r) => `${t(KIND[r.kind])}${r.sub ? ` · ${label(r.sub)}` : ""}` },
    { key: "days", label: t("days"), num: true, render: (r) => (r.kind === "leave" ? n(r.days) : r.kind === "advance" ? `${r.days} ${t("installments")}` : "") },
    { key: "amount", label: `${t("amount")} (${t("egp")})`, num: true, render: (r) => (r.amount != null ? egp(r.amount) : "") },
    { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
    { key: "approver", label: t("approver"), render: (r) => r.approver ?? t("owner" as Key) },
    { key: "note", label: t("note"), render: (r) => <span className="muted">{r.note ?? ""}</span> },
  ];

  return (
    <>
      <div className="toolbar">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t("all")}</option>
          {["pending", "approved", "paid", "rejected", "cancelled"].map((s) => <option key={s} value={s}>{t(s as Key)}</option>)}
        </select>
        <label>{t("payDate")} <DateInput value={payDate} onChange={(e) => setPayDate(e.target.value)} /></label>
        <select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m} value={m}>{t(m as Key)}</option>)}</select>
        <button className="primary" disabled={!pick.size} onClick={payClaims}>{t("paySelected")} ({pick.size})</button>
      </div>
      {err && <div className="form-error">{err}</div>}
      <Async q={res}>{(rows) => <Table<Req> rows={rows} cols={cols} />}</Async>
    </>
  );
}

function Penalties() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const base = `/c/${companyId}/nas`;
  const [month, setMonth] = useState(thisMonth());
  const res = useApi<Penalty[]>(`${base}/penalties?month=${month}`);
  const people = useApi<PayRow[]>(`${base}/pay-data`);
  const { err, run } = useErr();
  const fields: Field[] = [
    { key: "employeeId", label: t("employee"), type: "select", required: true, options: (people.data ?? []).filter((p) => p.status === "active").map((p) => ({ value: p.id, label: p.fullName })) },
    { key: "days", label: t("penaltyDays"), type: "text", required: true, dir: "ltr", hint: t("penaltyHint") },
    { key: "reason", label: t("reason"), type: "text", required: true, wide: true },
  ];
  return (
    <>
      <div className="toolbar"><label>{t("month")} <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label></div>
      <Card title={t("add")}>
        {people.data && (
          <EntityForm
            key={month}
            fields={fields}
            submitLabel={t("add")}
            onSubmit={async (v) => {
              await api(`${base}/penalties`, { method: "POST", body: { ...v, days: Number(v.days), month } });
              res.reload();
            }}
          />
        )}
      </Card>
      {err && <div className="form-error">{err}</div>}
      <Async q={res}>
        {(rows) => (
          <Table<Penalty>
            rows={rows}
            cols={[
              { key: "employee", label: t("employee"), className: "strong" },
              { key: "days", label: t("penaltyDays"), num: true },
              { key: "reason", label: t("reason") },
              { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
              {
                key: "x", label: "", render: (r) => r.status === "active" && (
                  <button className="small" onClick={() => run(async () => { await api(`${base}/penalties/${r.id}/cancel`, { method: "POST", body: {} }); res.reload(); })}>{t("cancel")}</button>
                ),
              },
            ]}
          />
        )}
      </Async>
    </>
  );
}

function PayData() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const base = `/c/${companyId}/nas`;
  const res = useApi<PayRow[]>(`${base}/pay-data`);
  const [edit, setEdit] = useState<PayRow | null>(null);
  const fields: Field[] = [
    { key: "basicSalary", label: `${t("basicSalary")} (${t("egp")})`, type: "money", optional: true },
    { key: "fixedAllowances", label: `${t("fixedAllowances")} (${t("egp")})`, type: "money" },
    { key: "collectionTarget", label: `${t("collectionTarget")} (${t("egp")})`, type: "money", optional: true },
    { key: "payMethod", label: t("payMethod"), type: "select", required: true, options: [{ value: "cash", label: t("cash") }, { value: "bank", label: t("bank") }] },
    { key: "bankAccount", label: t("bankAccount"), type: "text", dir: "ltr" },
    { key: "insured", label: t("insured"), type: "checkbox" },
    { key: "insurableWage", label: `${t("insurableWage")} (${t("egp")})`, type: "money", optional: true, hint: t("basicSalary") },
    { key: "insuranceNo", label: t("insuranceNo"), type: "text", dir: "ltr" },
    { key: "taxed", label: t("taxed"), type: "checkbox" },
    { key: "nationalId", label: t("nationalId"), type: "text", dir: "ltr" },
    { key: "birthDate", label: t("birthDate"), type: "date" },
    { key: "leaveAdjust", label: t("leaveAdjust"), type: "text", dir: "ltr" },
  ];
  return (
    <>
      <p className="muted small">{t("payDataHint")}</p>
      {edit && (
        <Card title={`${edit.fullName} · ${edit.code}`}>
          <EntityForm
            key={edit.id}
            fields={fields}
            initial={{ ...edit, leaveAdjust: String(edit.leaveAdjust) }}
            submitLabel={t("save")}
            onCancel={() => setEdit(null)}
            onSubmit={async (v) => {
              if ("leaveAdjust" in v) v.leaveAdjust = Number(v.leaveAdjust ?? 0);
              await api(`${base}/pay-data/${edit.id}`, { method: "PATCH", body: v });
              setEdit(null);
              res.reload();
            }}
          />
        </Card>
      )}
      <Async q={res}>
        {(rows) => (
          <Table<PayRow>
            rows={rows}
            onRow={setEdit}
            cols={[
              { key: "code", label: t("code") },
              { key: "fullName", label: t("name"), className: "strong", render: (r) => <>{r.fullName}{r.status !== "active" && <> <Badge value="inactive" label={t("left")} /></>}</> },
              { key: "jobTitle", label: t("jobTitle"), render: (r) => r.jobTitle ?? "" },
              { key: "basicSalary", label: t("basicSalary"), num: true, render: (r) => (r.basicSalary == null ? <span className="muted">{t("notOnPayroll")}</span> : egp(r.basicSalary)) },
              { key: "fixedAllowances", label: t("allowancesCol"), num: true, render: (r) => egp(r.fixedAllowances) },
              { key: "insured", label: t("insured"), render: (r) => (r.insured ? t("yes") : t("no")) },
              { key: "payMethod", label: t("payMethod"), render: (r) => label(r.payMethod) },
              { key: "leave", label: t("leaveLeft"), num: true, value: (r) => r.leave.left, render: (r) => `${n(r.leave.left)} / ${n(r.leave.due)}` },
            ]}
          />
        )}
      </Async>
    </>
  );
}

export function PaySettings({ canEdit }: { canEdit: boolean }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const res = useApi<Settings>(`/c/${companyId}/nas/settings`);
  const [saved, setSaved] = useState(false);
  return (
    <Async q={res}>
      {(d) => {
        const c = d.current;
        const cats = d.categories.map((k) => ({ value: k.id, label: k.name }));
        const flat: Record<string, unknown> = {
          ...c,
          validFrom: today().slice(0, 8) + "01",
          alFirstYear: c.annualLeave.firstYear, alNormal: c.annualLeave.normal, alSenior: c.annualLeave.senior,
          ...Object.fromEntries(Object.entries(c.leaveRules ?? {}).map(([k, x]) => [`lr_${k}`, x])),
          taxBrackets: (c.taxBrackets as [number | null, number][]).map(([lim, bp]) => `${lim == null ? "*" : lim / 100} ${bp / 100}`).join("\n"),
          holidays: (c.holidays as string[]).join("\n"),
          ...Object.fromEntries(DAYS.map((k, i) => [`wd_${k}`, (c.weekend as number[]).includes(i)])),
          ...Object.fromEntries(["salaries", "fieldSalaries", "allowances", "advances"].map((k) => [`cat_${k}`, c.categories[k] ?? d.suggested[k] ?? ""])),
        };
        const fields: Field[] = [
          { key: "validFrom", label: t("validFrom"), type: "date", required: true },
          { key: "insEmployeeBp", label: `${t("insEmployeeBp")} %`, type: "pct", required: true },
          { key: "insEmployerBp", label: `${t("insEmployerBp")} %`, type: "pct", required: true },
          { key: "insMin", label: `${t("insMin")} (${t("egp")})`, type: "money", required: true },
          { key: "insMax", label: `${t("insMax")} (${t("egp")})`, type: "money", required: true },
          { key: "taxExemption", label: `${t("taxExemption")} (${t("egp")})`, type: "money", required: true },
          { key: "martyrsBp", label: `${t("martyrsBp")} %`, type: "pct", required: true },
          { key: "taxBrackets", label: t("taxBrackets"), type: "textarea", hint: t("taxBracketsHint"), required: true },
          { key: "dayDivisor", label: t("dayDivisor"), type: "int", required: true },
          ...DAYS.map((k): Field => ({ key: `wd_${k}`, label: `${t("weekendDays")}: ${t(k)}`, type: "checkbox" })),
          { key: "holidays", label: t("holidays"), type: "textarea", hint: t("holidaysHint") },
          { key: "alFirstYear", label: t("alFirstYear"), type: "int", required: true },
          { key: "alNormal", label: t("alNormal"), type: "int", required: true },
          { key: "alSenior", label: t("alSenior"), type: "int", required: true },
          { key: "lr_annualNoticeDays", label: t("lrAnnualNoticeDays"), type: "int", required: true },
          { key: "lr_emergencyMaxRequest", label: t("lrEmergencyMaxRequest"), type: "int", required: true },
          { key: "lr_emergencyPerYear", label: t("lrEmergencyPerYear"), type: "int", required: true },
          { key: "lr_emergencyBackDays", label: t("lrEmergencyBackDays"), type: "int", required: true },
          { key: "penaltyMaxDaysMonth", label: t("penaltyMaxDaysMonth"), type: "int", required: true },
          { key: "incentiveRateBp", label: `${t("incentiveRateBp")} %`, type: "pct", required: true },
          { key: "incentiveMinAchievementBp", label: `${t("incentiveMinAchievementBp")} %`, type: "pct", required: true },
          { key: "incentiveCap", label: `${t("incentiveCap")} (${t("egp")})`, type: "money", optional: true },
          { key: "allowancePayDay", label: t("allowancePayDay"), type: "int", required: true },
          { key: "cat_salaries", label: t("catSalaries"), type: "select", options: cats, required: true },
          { key: "cat_fieldSalaries", label: t("catFieldSalaries"), type: "select", options: cats, required: true },
          { key: "cat_allowances", label: t("catAllowances"), type: "select", options: cats, required: true },
          { key: "cat_advances", label: t("catAdvances"), type: "select", options: cats, required: true },
        ];
        return (
          <>
            <p className="muted small">{t("settingsVersionHint")}</p>
            {d.history.length > 0 && <p className="muted small">{t("validFrom")}: {d.history.map((h) => h.validFrom).join(" · ")}</p>}
            {saved && <p className="notice">{t("saved")}</p>}
            <Card>
              {canEdit ? (
                <EntityForm
                  fields={fields}
                  initial={flat}
                  submitLabel={t("save")}
                  onSubmit={async (v) => {
                    const all = { ...flat, ...v };
                    const lines = String(all.taxBrackets ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
                    const body = {
                      validFrom: all.validFrom,
                      insEmployeeBp: all.insEmployeeBp, insEmployerBp: all.insEmployerBp, insMin: all.insMin, insMax: all.insMax,
                      taxExemption: all.taxExemption, martyrsBp: all.martyrsBp, dayDivisor: all.dayDivisor, penaltyMaxDaysMonth: all.penaltyMaxDaysMonth,
                      incentiveRateBp: all.incentiveRateBp, incentiveMinAchievementBp: all.incentiveMinAchievementBp, incentiveCap: all.incentiveCap ?? null,
                      allowancePayDay: all.allowancePayDay,
                      taxBrackets: lines.map((l) => {
                        const [lim, rate] = l.replace(/,/g, "").split(/\s+/);
                        return [lim === "*" ? null : Math.round(Number(lim) * 100), Math.round(Number(rate) * 100)];
                      }),
                      weekend: DAYS.map((k, i) => (all[`wd_${k}`] ? i : -1)).filter((i) => i >= 0),
                      holidays: String(all.holidays ?? "").split(/\s+/).filter(Boolean),
                      annualLeave: { firstYear: all.alFirstYear, normal: all.alNormal, senior: all.alSenior, seniorYears: c.annualLeave.seniorYears, seniorAge: c.annualLeave.seniorAge },
                      leaveRules: { annualNoticeDays: all.lr_annualNoticeDays, emergencyMaxRequest: all.lr_emergencyMaxRequest, emergencyPerYear: all.lr_emergencyPerYear, emergencyBackDays: all.lr_emergencyBackDays },
                      categories: { salaries: all.cat_salaries, fieldSalaries: all.cat_fieldSalaries, allowances: all.cat_allowances, advances: all.cat_advances },
                    };
                    await api(`/c/${companyId}/nas/settings`, { method: "POST", body });
                    setSaved(true);
                    res.reload();
                  }}
                  key={JSON.stringify(c)}
                />
              ) : (
                <SettingsView flat={flat} fields={fields} />
              )}
            </Card>
          </>
        );
      }}
    </Async>
  );
}

function SettingsView({ flat, fields }: { flat: Record<string, unknown>; fields: Field[] }) {
  return (
    <dl className="facts">
      {fields.filter((f) => f.type !== "checkbox" && !f.key.startsWith("cat_")).map((f) => (
        <div key={f.key}>
          <dt>{f.label}</dt>
          <dd>{f.type === "money" ? egp(flat[f.key] as number) : f.type === "pct" ? `${(flat[f.key] as number) / 100}%` : String(flat[f.key] ?? "—")}</dd>
        </div>
      ))}
    </dl>
  );
}
