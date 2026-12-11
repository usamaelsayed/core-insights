import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { EntityForm, useFieldError } from "../components/form";
import { Async, Badge, Card, Kpi, PageHead, sum, Table, type Col } from "../components/ui";
import { date, egp, n, today } from "../format";
import { useI18n } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { SlipLines } from "./MyRequests";
import { ask } from "../components/dialog";
import { DateInput } from "../components/DateInput";

type Run = { id: string; month: string; status: string; payDate: string | null; people: number; gross: number; net: number; insEmployee: number; insEmployer: number; tax: number; martyrs: number; incentive: number; advances: number };
type Line = {
  employeeId: string; code: string; employee: string; jobTitle: string | null; payMethod: string; isRep: number;
  basic: number; allowances: number; incentive: number; incentiveManual: number; bonus: number; gross: number; unpaidDays: number;
  unpaidDeduction: number; penaltyDeduction: number; advanceDeduction: number; otherDeduction: number; insWage: number;
  insEmployee: number; insEmployer: number; tax: number; martyrs: number; net: number; note: string | null; cashEntryId: string | null;
  details: { offDays: number; unpaidLeave: number; overLeave: number; collections: number; target: number | null; achievement: number | null; penaltyDays: number; penaltyDaysAsked: number; advanceDue: number; taxable: number; leave: { due: number; used: number; left: number } } | null;
};
type Detail = { run: { id: string; month: string; status: string; payDate: string | null; approvedBy: string | null }; lines: Line[] };

const prevMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

/** Payroll months, newest first, and starting a new one. */
export function Payroll() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const navigate = useNavigate();
  const res = useApi<Run[]>(`/c/${companyId}/nas/payroll`);
  const [month, setMonth] = useState(prevMonth());
  const errText = useFieldError();
  const [err, setErr] = useState<string | null>(null);
  const create = async () => {
    setErr(null);
    try {
      const r = await api<{ id: string }>(`/c/${companyId}/nas/payroll`, { method: "POST", body: { month } });
      navigate(r.id);
    } catch (e) {
      setErr(e instanceof ApiError && e.body?.fields ? errText(Object.values(e.body.fields)[0] as string) : String(e));
    }
  };
  const cols: Col<Run>[] = [
    { key: "month", label: t("month"), className: "strong", render: (r) => <Link to={r.id}>{r.month}</Link> },
    { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
    { key: "people", label: t("people"), num: true },
    { key: "gross", label: t("gross"), num: true, render: (r) => egp(r.gross) },
    { key: "net", label: t("net"), num: true, render: (r) => egp(r.net) },
    { key: "remit", label: t("toRemit"), num: true, value: (r) => r.insEmployee + r.insEmployer + r.tax + r.martyrs, render: (r) => egp(r.insEmployee + r.insEmployer + r.tax + r.martyrs) },
    { key: "payDate", label: t("payDate"), render: (r) => date(r.payDate) },
  ];
  return (
    <>
      <PageHead title={t("payroll")}>
        <label>{t("month")} <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <button className="primary" onClick={create}>{t("newPayroll")}</button>
      </PageHead>
      {err && <div className="form-error">{err}</div>}
      <Async q={res}>{(rows) => <Table<Run> rows={rows} cols={cols} onRow={(r) => navigate(r.id)} />}</Async>
    </>
  );
}

/** One month: every line, editable while draft; approve posts net pay to the cash book. */
export function PayrollRun() {
  const { t } = useI18n();
  const { companyId, runId } = useParams();
  const navigate = useNavigate();
  const company = useCompany();
  const base = `/c/${companyId}/nas/payroll/${runId}`;
  const res = useApi<Detail>(base);
  const [open, setOpen] = useState<string | null>(null);
  const [payDate, setPayDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const errText = useFieldError();

  const act = async (path: string, method = "POST", confirmText?: string, after?: () => void) => {
    if (confirmText && !(await ask.confirm(confirmText))) return;
    setBusy(true);
    setErr(null);
    try {
      await api(`${base}${path}`, { method, body: path === "/approve" ? { payDate } : {} });
      after ? after() : res.reload();
    } catch (e) {
      setErr(e instanceof ApiError && e.body?.fields ? Object.values(e.body.fields).map((x) => errText(x as string)).join(" · ") : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Async q={res}>
      {({ run, lines }) => {
        const draft = run.status === "draft";
        const tot = (f: (l: Line) => number) => sum(lines, f);
        const line = lines.find((l) => l.employeeId === open);
        const cols: Col<Line>[] = [
          { key: "employee", label: t("employee"), className: "strong", render: (l) => <>{l.employee}<div className="muted small">{l.jobTitle ?? ""}</div></> },
          { key: "basic", label: t("basicSalary"), num: true, render: (l) => egp(l.basic), total: () => egp(tot((l) => l.basic)) },
          { key: "allowances", label: t("allowancesCol"), num: true, render: (l) => egp(l.allowances), total: () => egp(tot((l) => l.allowances)) },
          { key: "incentive", label: t("incentive"), num: true, render: (l) => <>{egp(l.incentive)}{l.incentiveManual ? <span className="muted small"> ({t("manual")})</span> : null}</>, total: () => egp(tot((l) => l.incentive)) },
          { key: "bonus", label: t("bonus"), num: true, render: (l) => egp(l.bonus), total: () => egp(tot((l) => l.bonus)) },
          { key: "gross", label: t("gross"), num: true, render: (l) => egp(l.gross), total: () => egp(tot((l) => l.gross)) },
          { key: "ded", label: t("unpaidDed"), num: true, value: (l) => l.unpaidDeduction + l.penaltyDeduction + l.otherDeduction, render: (l) => egp(l.unpaidDeduction + l.penaltyDeduction + l.otherDeduction), total: () => egp(tot((l) => l.unpaidDeduction + l.penaltyDeduction + l.otherDeduction)) },
          { key: "insEmployee", label: t("insEmployee"), num: true, render: (l) => egp(l.insEmployee), total: () => egp(tot((l) => l.insEmployee)) },
          { key: "tax", label: t("incomeTax"), num: true, render: (l) => egp(l.tax), total: () => egp(tot((l) => l.tax)) },
          { key: "advanceDeduction", label: t("advanceDed"), num: true, render: (l) => egp(l.advanceDeduction), total: () => egp(tot((l) => l.advanceDeduction)) },
          { key: "net", label: t("net"), num: true, render: (l) => <strong>{egp(l.net)}</strong>, total: () => <strong>{egp(tot((l) => l.net))}</strong> },
        ];
        return (
          <>
            <PageHead title={`${t("payroll")} ${run.month}`}>
              <Badge value={run.status} />
              {draft && <button disabled={busy} onClick={() => act("/recalc")}>{t("recalc")}</button>}
              {draft && <button disabled={busy} onClick={() => act("", "DELETE", t("deleteDraft") + "؟", () => navigate(".."))}>{t("deleteDraft")}</button>}
              {draft && company.role === "owner" && (
                <>
                  <label>{t("payDate")} <DateInput value={payDate} onChange={(e) => setPayDate(e.target.value)} /></label>
                  <button className="primary" disabled={busy} onClick={() => act("/approve", "POST", t("approvePayrollConfirm"))}>{t("approvePayroll")}</button>
                </>
              )}
              {run.status === "approved" && company.role === "owner" && <button disabled={busy} onClick={() => act("/void", "POST", t("voidPayrollConfirm"))}>{t("voidPayroll")}</button>}
            </PageHead>
            {err && <div className="form-error">{err}</div>}
            <div className="kpis">
              <Kpi label={t("people")} value={n(lines.length)} />
              <Kpi label={t("net")} value={egp(tot((l) => l.net), false)} sub={t("egp")} />
              <Kpi label={t("toRemit")} value={egp(tot((l) => l.insEmployee + l.insEmployer + l.tax + l.martyrs), false)} sub={`${t("insEmployee")} + ${t("insEmployer")} + ${t("incomeTax")}`} />
              <Kpi label={t("employerCost")} value={egp(tot((l) => l.gross + l.insEmployer), false)} sub={t("egp")} />
              {run.payDate && <Kpi label={t("payDate")} value={date(run.payDate)} sub={run.approvedBy ?? ""} />}
            </div>
            <Table<Line> rows={lines} cols={cols} onRow={(l) => setOpen(open === l.employeeId ? null : l.employeeId)} />
            {line && (
              <Card title={`${line.employee} · ${line.code}`}>
                <div className="grid-2">
                  <div>
                    <SlipLines s={{ ...line, month: run.month, payDate: run.payDate }} />
                    <p className="muted small">{t("insEmployer")}: {egp(line.insEmployer)} · {t("insurableWage")}: {egp(line.insWage)}</p>
                  </div>
                  <div>
                    <h3>{t("howCalculated")}</h3>
                    {line.details && (
                      <dl className="facts compact">
                        {line.isRep ? <div><dt>{t("collections")}</dt><dd>{egp(line.details.collections)}{line.details.achievement != null ? ` · ${t("achievement")} ${line.details.achievement / 100}%` : ""}</dd></div> : null}
                        <div><dt>{t("offDays")}</dt><dd>{line.details.offDays}</dd></div>
                        <div><dt>{t("unpaid")}</dt><dd>{line.details.unpaidLeave}</dd></div>
                        <div><dt>{t("overLeave")}</dt><dd>{line.details.overLeave}</dd></div>
                        <div><dt>{t("penaltyDays")}</dt><dd>{line.details.penaltyDays}{line.details.penaltyDaysAsked > line.details.penaltyDays ? ` (${line.details.penaltyDaysAsked})` : ""}</dd></div>
                        <div><dt>{t("leaveBalance")}</dt><dd>{line.details.leave.left} / {line.details.leave.due}</dd></div>
                        <div><dt>{t("taxableMonthly")}</dt><dd>{egp(line.details.taxable)}</dd></div>
                      </dl>
                    )}
                    {draft && (
                      <EntityForm
                        key={line.employeeId + line.incentive + line.bonus + line.otherDeduction}
                        fields={[
                          { key: "incentive", label: `${t("incentive")} (${t("egp")})`, type: "money", optional: true, hint: t("incentiveAuto") },
                          { key: "bonus", label: `${t("bonus")} (${t("egp")})`, type: "money" },
                          { key: "otherDeduction", label: `${t("otherDed")} (${t("egp")})`, type: "money" },
                          { key: "note", label: t("note"), type: "text", wide: true },
                        ]}
                        initial={{ incentive: line.incentiveManual ? line.incentive : null, bonus: line.bonus, otherDeduction: line.otherDeduction, note: line.note }}
                        submitLabel={t("save")}
                        onSubmit={async (v) => {
                          await api(`${base}/lines/${line.employeeId}`, { method: "PATCH", body: v });
                          res.reload();
                        }}
                      />
                    )}
                    {!draft && line.note && <p>{line.note}</p>}
                  </div>
                </div>
              </Card>
            )}
          </>
        );
      }}
    </Async>
  );
}
