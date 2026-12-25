import { useState } from "react";
import { StoresSettings } from "../components/stores";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { EntityForm, send, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { useI18n, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi, useSession } from "../session";
import { Branding } from "./Branding";
import { PrintSettings } from "./PrintSettings";
import { CrmSettings } from "./Crm";
import { PaySettings } from "./HrDesk";
import { Organization } from "./Organization";
import { ServiceTypes } from "./Activities";
import { Team } from "./Team";

const TABS = ["company", "users", "organization", "salesTab", "hrTab", "crmTab"] as const;
type Tab = (typeof TABS)[number];

type Category = { id: string; name: string; flow: string; pnlTreatment: string; active: number };

export function Settings() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const { refresh } = useSession();
  const role = useCompany()?.role;
  const base = `/c/${companyId}`;
  const q = useApi<Record<string, unknown>>(`${base}/settings`);
  const [saved, setSaved] = useState(false);
  const owner = role === "owner";
  const [params, setParams] = useSearchParams();
  const tabs = TABS.filter((k) => k !== "users" || owner);
  const tab: Tab = (tabs as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "company";

  const company: Field[] = [
    { key: "nameAr", label: t("nameAr"), required: true },
    { key: "nameEn", label: t("nameEn"), required: true },
    { key: "address", label: t("address"), wide: true },
    { key: "phone", label: t("phone"), dir: "ltr" },
    { key: "email", label: t("email"), dir: "ltr" },
    { key: "website", label: t("website"), dir: "ltr" },
    { key: "taxId", label: t("taxId"), dir: "ltr" },
    { key: "commercialReg", label: t("commercialReg"), dir: "ltr" },
  ];
  const rules: Field[] = [
    { key: "defaultVatBp", label: t("vatRate"), type: "pct", required: true },
    { key: "defaultCreditLimit", label: `${t("creditLimit")} (${t("egp")})`, type: "money", required: true },
    { key: "defaultTermsDays", label: t("terms"), type: "int", required: true },
    { key: "nearLimitBp", label: t("nearLimitPct"), type: "pct", required: true },
    { key: "dormantDays", label: t("dormantDays"), type: "int", required: true },
    { key: "expiryWarnDays", label: t("expiryWarnDays"), type: "int", required: true },
    { key: "expiryCriticalDays", label: t("expiryCriticalDays"), type: "int", required: true },
    { key: "defaultReorderLevel", label: t("reorderLevel"), type: "int", required: true },
    { key: "openingCash", label: `${t("openingCash")} (${t("egp")})`, type: "money", required: true },
    { key: "cashStartDate", label: t("cashStart"), type: "date" },
  ];

  const save = async (v: Record<string, unknown>) => {
    await send(`${base}/settings`, "PATCH", v);
    setSaved(true);
    q.reload();
    if ("nameAr" in v || "nameEn" in v) refresh();
  };

  return (
    <>
      <PageHead title={t("settings")}>{saved && <Badge value="ok" label={t("settingsSaved")} />}</PageHead>
      <div className="tabs">
        {tabs.map((k) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => { setSaved(false); setParams({ tab: k }, { replace: true }); }}>{t(k)}</button>
        ))}
      </div>
      {(tab === "company" || tab === "salesTab") && (
        <Async q={q}>
          {(s) => (
            <fieldset disabled={!owner} className="plain">
              {tab === "company" ? (
                <Card title={t("companyInfo")}>
                  <EntityForm key={`c${JSON.stringify(s)}`} fields={company} initial={s} submitLabel={t("saveChanges")} onSubmit={save} />
                </Card>
              ) : (
                <Card title={t("rules")}>
                  <EntityForm key={`r${JSON.stringify(s)}`} fields={rules} initial={s} submitLabel={t("saveChanges")} onSubmit={save} />
                </Card>
              )}
            </fieldset>
          )}
        </Async>
      )}
      {tab === "company" && owner && <PrintSettings base={base} />}
      {tab === "company" && owner && <Branding base={base} />}
      {tab === "company" && owner && <DangerZone base={base} />}
      {tab === "users" && owner && <Team />}
      {tab === "organization" && <Organization canEdit={owner || role === "accountant"} />}
      {tab === "salesTab" && <StoresSettings base={base} canEdit={owner} />}
      {tab === "salesTab" && <CashCategories base={base} canEdit={role === "owner" || role === "accountant"} />}
      {tab === "hrTab" && <PaySettings canEdit={owner} />}
      {tab === "crmTab" && (owner ? <><CrmSettings /><ServiceTypes /></> : <ServiceTypes />)}
    </>
  );
}

function CashCategories({ base, canEdit }: { base: string; canEdit: boolean }) {
  const { t } = useI18n();
  const q = useApi<Category[]>(`${base}/cash-categories`);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const fields: Field[] = [
    { key: "name", label: t("name"), required: true },
    { key: "flow", label: t("flow"), type: "select", required: true, options: [{ value: "out", label: t("moneyOut") }, { value: "in", label: t("moneyIn") }] },
    { key: "pnlTreatment", label: t("treatment"), type: "select", required: true, options: ["operating_expense", "other_income", "inventory_cogs", "not_in_pnl"].map((v) => ({ value: v, label: t(v as Key) })) },
  ];
  return (
    <Card title={t("categories")} extra={canEdit && !adding && <button className="small" onClick={() => { setEditing(null); setAdding(true); }}>{t("add")}</button>}>
      {adding && (
        <EntityForm fields={fields} submitLabel={t("create")} onCancel={() => setAdding(false)}
          onSubmit={async (v) => { await send(`${base}/cash-categories`, "POST", v); setAdding(false); q.reload(); }} />
      )}
      {editing && (
        <>
          <p className="notice">{t("categoryEditNote")}</p>
          {/* In or out stays as it is: changing it would flip every past entry. */}
          <EntityForm key={editing.id} fields={fields.filter((f) => f.key !== "flow")} initial={editing} submitLabel={t("saveChanges")} onCancel={() => setEditing(null)}
            onSubmit={async (v) => { await send(`${base}/cash-categories/${editing.id}`, "PATCH", v); setEditing(null); q.reload(); }} />
        </>
      )}
      <Async q={q}>
        {(rows) => (
          <Table rows={rows} cols={[
            { key: "name", label: t("name"), className: "strong" },
            { key: "flow", label: t("flow"), render: (r) => (r.flow === "in" ? t("moneyIn") : t("moneyOut")) },
            { key: "pnlTreatment", label: t("treatment"), render: (r) => t(r.pnlTreatment as Key) },
            { key: "active", label: t("status"), render: (r) => (
              canEdit
                ? <button className="small" onClick={async () => { await send(`${base}/cash-categories/${r.id}`, "PATCH", { active: !r.active }); q.reload(); }}>{r.active ? t("active") : t("inactive")}</button>
                : <Badge value={r.active ? "active" : "inactive"} />
            ) },
            ...(canEdit ? [{ key: "x", label: "", render: (r: Category) => <button className="small" onClick={() => { setAdding(false); setEditing(r); }}>{t("edit")}</button> }] : []),
          ]} />
        )}
      </Async>
    </Card>
  );
}

type ResetCounts = { customers: number; products: number; invoices: number; receipts: number; returns: number; stockIns: number; suppliers: number; cashEntries: number; reps: number; bricks: number };

/** Owner only: delete every record of the company but keep its details, settings and team. */
function DangerZone({ base }: { base: string }) {
  const { t, lang } = useI18n();
  const company = useCompany();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const counts = useApi<ResetCounts>(open ? `${base}/reset` : null);
  const name = lang === "ar" ? company.nameAr : company.nameEn;
  const matches = typed.trim() !== "" && [company.nameAr.trim(), company.nameEn.trim()].includes(typed.trim());

  async function run() {
    setBusy(true);
    setErr("");
    try {
      await send(`${base}/reset`, "POST", { confirm: typed.trim() });
      nav("../import", { replace: true }); // the next step after a fresh start
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const items: [Key, keyof ResetCounts][] = [
    ["customers", "customers"], ["products", "products"], ["invoices", "invoices"], ["receipts", "receipts"],
    ["returns", "returns"], ["stockIn", "stockIns"], ["suppliers", "suppliers"], ["cashBook", "cashEntries"],
    ["reps", "reps"], ["bricks", "bricks"],
  ];

  return (
    <Card title={t("dangerZone")} className="danger-card">
      <p>{t("resetExplain")}</p>
      <p className="muted small">{t("resetKeeps")}</p>
      {!open ? (
        <div className="entry-actions">
          <button className="danger" onClick={() => setOpen(true)}>{t("resetCompany")}</button>
          <button className="primary" onClick={() => nav("../import")}>{t("importCenter")}</button>
        </div>
      ) : (
        <div className="reset-box">
          <Async q={counts}>
            {(n) => (
              <ul className="reset-counts">
                {items.map(([k, f]) => <li key={f}><b className="num">{n[f].toLocaleString("en")}</b> {t(k)}</li>)}
              </ul>
            )}
          </Async>
          <label>
            {t("resetTypeName")} <b>{name}</b>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </label>
          {err && <div className="form-error">{err}</div>}
          <div className="entry-actions">
            <button onClick={() => { setOpen(false); setTyped(""); }}>{t("cancel")}</button>
            <button className="danger solid" disabled={!matches || busy} onClick={run}>{busy ? t("loading") : t("resetConfirm")}</button>
          </div>
        </div>
      )}
    </Card>
  );
}
