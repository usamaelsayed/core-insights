import { useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api";
import { Drafts, FreshForm, useFormParam } from "../components/drafts";
import { SyncBar, useSynced } from "../components/sync";
import { EntityForm, type Field } from "../components/form";
import { Async, Badge, Card, Kpi, PageHead, Table, type Col } from "../components/ui";
import { date, egp, n, today } from "../format";
import { useI18n, useLabel, type Key } from "../i18n";
import { useApi } from "../session";
import { ask } from "../components/dialog";

type Leave = { id: string; type: string; fromDate: string; toDate: string; days: number; status: string; note: string | null };
type Claim = { id: string; date: string; kind: string; amount: number; note: string | null; status: string; paidOn: string | null };
type Advance = { id: string; amount: number; installments: number; note: string | null; status: string; paidOn: string | null; createdAt: string };
export type Slip = {
  month: string; payDate: string | null; basic: number; allowances: number; incentive: number; bonus: number; gross: number; unpaidDays: number;
  unpaidDeduction: number; penaltyDeduction: number; advanceDeduction: number; otherDeduction: number; insEmployee: number; tax: number; martyrs: number; net: number;
};
type Me = {
  employee: { id: string; name: string; code: string } | null;
  balance?: { year: number; due: number; used: number; left: number; pending: number };
  leaves?: Leave[]; claims?: Claim[]; advances?: Advance[]; payslips?: Slip[]; allowancePayDay?: number;
  leaveRules?: { annualNoticeDays: number; emergencyMaxRequest: number; emergencyPerYear: number; emergencyBackDays: number };
};

/** One payslip, line by line. Shared with the payroll screen. */
export function SlipLines({ s }: { s: Slip }) {
  const { t } = useI18n();
  const rows: [Key, number, boolean?][] = [
    ["basicSalary", s.basic], ["allowancesCol", s.allowances], ["incentive", s.incentive], ["bonus", s.bonus], ["gross", s.gross, true],
    ["unpaidDed", -s.unpaidDeduction], ["penaltyDed", -s.penaltyDeduction], ["insEmployee", -s.insEmployee], ["incomeTax", -s.tax],
    ["martyrs", -s.martyrs], ["advanceDed", -s.advanceDeduction], ["otherDed", -s.otherDeduction], ["net", s.net, true],
  ];
  return (
    <table className="slip">
      <tbody>
        {rows.filter(([, v, strong]) => v !== 0 || strong).map(([k, v, strong]) => (
          <tr key={k} className={strong ? "strong" : undefined}>
            <td>{t(k)}{k === "unpaidDed" && s.unpaidDays ? ` (${s.unpaidDays})` : ""}</td>
            <td className="num">{egp(v)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Self-service for anyone linked to an employee: leave, allowances, advances, payslips. */
export function MyRequests() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const base = `/c/${companyId}/nas`;
  const me = useApi<Me>(`${base}/me`, true);
  useSynced(me.reload);
  const [form, setForm] = useFormParam();
  const tab = form === "allowance" || form === "advance" ? form : "leave";
  const setTab = (k: typeof tab) => setForm(k, true); // an empty form of that kind
  const [done, setDone] = useState<string | null>(null);
  const [slip, setSlip] = useState<Slip | null>(null);

  const withdraw = async (kind: string, id: string) => {
    if (!(await ask.confirm(t("confirmWithdraw"), { danger: true }))) return;
    await api(`${base}/requests/${kind}/${id}/cancel`, { method: "POST", body: {} });
    me.reload();
  };
  const withdrawCol = <T extends { id: string; status: string }>(kind: string): Col<T> => ({
    key: "x", label: "", render: (r) => (r.status === "pending" ? <button className="small" onClick={() => withdraw(kind, r.id)}>{t("withdraw")}</button> : null),
  });

  const r = me.data?.leaveRules;
  const leaveHint = r ? t("leaveRulesHint").replace("{n}", String(r.annualNoticeDays)).replace("{m}", String(r.emergencyMaxRequest)).replace("{y}", String(r.emergencyPerYear)) : undefined;
  const forms: Record<typeof tab, { fields: Field[]; path: string }> = {
    leave: {
      path: "leave",
      fields: [
        { key: "type", label: t("type"), type: "select", required: true, options: ["annual", "emergency", "sick", "unpaid", "other_paid"].map((v) => ({ value: v, label: t(v as Key) })), hint: leaveHint },
        { key: "fromDate", label: t("fromDate"), type: "date", required: true },
        { key: "toDate", label: t("toDate"), type: "date", required: true },
        { key: "note", label: t("note"), type: "textarea", wide: true },
      ],
    },
    allowance: {
      path: "allowances",
      fields: [
        { key: "kind", label: t("type"), type: "select", required: true, options: ["transport", "phone", "car", "meals", "other"].map((v) => ({ value: v, label: t(v as Key) })) },
        { key: "date", label: t("date"), type: "date", required: true },
        { key: "amount", label: `${t("amount")} (${t("egp")})`, type: "money", required: true },
        { key: "note", label: t("note"), type: "textarea", wide: true },
      ],
    },
    advance: {
      path: "advances",
      fields: [
        { key: "amount", label: `${t("amount")} (${t("egp")})`, type: "money", required: true },
        { key: "installments", label: t("installments"), type: "int", required: true },
        { key: "note", label: t("reason"), type: "textarea", wide: true },
      ],
    },
  };

  return (
    <>
      <PageHead title={t("myRequests")} />
      <Async q={me}>
        {(d) => !d.employee ? <p className="state">{t("noEmployeeLink")}</p> : (
          <>
            <div className="kpis">
              <Kpi label={`${t("leaveDue")} ${d.balance!.year}`} value={n(d.balance!.due)} />
              <Kpi label={t("leaveUsed")} value={n(d.balance!.used)} />
              <Kpi label={t("leaveLeft")} value={n(d.balance!.left)} tone={d.balance!.left < 0 ? "bad" : undefined} />
              <Kpi label={t("leavePending")} value={n(d.balance!.pending)} />
            </div>

            <SyncBar />
            <Drafts kinds={["leave", "allowance", "advance"]} />
            <Card title={t("sendRequest")}>
              <div className="tabs">
                {(["leave", "allowance", "advance"] as const).map((k) => (
                  <button key={k} className={tab === k ? "active" : ""} onClick={() => { setTab(k); setDone(null); }}>{t(`${k}Req` as Key)}</button>
                ))}
              </div>
              {tab === "allowance" && <p className="muted small">{t("allowancesPaidOn")} {d.allowancePayDay}</p>}
              <FreshForm><EntityForm
                key={tab}
                draft={{ kind: tab, show: tab === "leave" ? ["type", "fromDate"] : tab === "allowance" ? ["kind", "amount"] : ["amount"], onDelete: () => setTab(tab),
                  later: (v) => ({ path: `${base}/${forms[tab].path}`, body: v }), onLater: () => { setTab(tab); setDone(t("sentLater")); } }}
                fields={forms[tab].fields}
                defaults={tab === "allowance" ? { date: today() } : tab === "advance" ? { installments: 1 } : undefined}
                submitLabel={t("sendRequest")}
                onSubmit={async (v, draft) => {
                  const r = await api<{ days?: number; overBalance?: number }>(`${base}/${forms[tab].path}`, { method: "POST", body: v, draft });
                  setDone(
                    `${t("requestSent")}` +
                      (r.days ? ` · ${r.days} ${t("workingDaysN")}` : "") +
                      (r.overBalance ? ` · ${r.overBalance} ${t("overBalanceWarn")}` : ""),
                  );
                  setTab(tab);
                  me.reload();
                }}
              /></FreshForm>
              {done && <p className="notice">{done}</p>}
            </Card>

            <Card title={t("leaveReq")}>
              <Table<Leave>
                rows={d.leaves!}
                cols={[
                  { key: "type", label: t("type"), render: (r) => label(r.type) },
                  { key: "fromDate", label: t("fromDate"), render: (r) => date(r.fromDate) },
                  { key: "toDate", label: t("toDate"), render: (r) => date(r.toDate) },
                  { key: "days", label: t("days"), num: true },
                  { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
                  { key: "note", label: t("note"), render: (r) => <span className="muted">{r.note ?? ""}</span> },
                  withdrawCol<Leave>("leave"),
                ]}
              />
            </Card>

            <Card title={t("allowanceReq")}>
              <Table<Claim>
                rows={d.claims!}
                cols={[
                  { key: "date", label: t("date"), render: (r) => date(r.date) },
                  { key: "kind", label: t("type"), render: (r) => label(r.kind) },
                  { key: "amount", label: `${t("amount")} (${t("egp")})`, num: true, render: (r) => egp(r.amount) },
                  { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
                  { key: "paidOn", label: t("payDate"), render: (r) => date(r.paidOn) },
                  { key: "note", label: t("note"), render: (r) => <span className="muted">{r.note ?? ""}</span> },
                  withdrawCol<Claim>("allowance"),
                ]}
              />
            </Card>

            <Card title={t("advanceReq")}>
              <Table<Advance>
                rows={d.advances!}
                cols={[
                  { key: "createdAt", label: t("date"), render: (r) => date(r.createdAt) },
                  { key: "amount", label: `${t("amount")} (${t("egp")})`, num: true, render: (r) => egp(r.amount) },
                  { key: "installments", label: t("installments"), num: true },
                  { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
                  { key: "paidOn", label: t("payDate"), render: (r) => date(r.paidOn) },
                  withdrawCol<Advance>("advance"),
                ]}
              />
            </Card>

            <Card title={t("payslips")}>
              <Table<Slip>
                rows={d.payslips!}
                onRow={(r) => setSlip(slip?.month === r.month ? null : r)}
                cols={[
                  { key: "month", label: t("month") },
                  { key: "gross", label: t("gross"), num: true, render: (r) => egp(r.gross) },
                  { key: "net", label: t("net"), num: true, render: (r) => <strong>{egp(r.net)}</strong> },
                  { key: "payDate", label: t("payDate"), render: (r) => date(r.payDate) },
                ]}
              />
              {slip && <SlipLines s={slip} />}
            </Card>
          </>
        )}
      </Async>
    </>
  );
}
