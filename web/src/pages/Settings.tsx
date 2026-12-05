import { useState } from "react";
import { useParams } from "react-router-dom";
import { EntityForm, send, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { useI18n, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi, useSession } from "../session";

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

  const company: Field[] = [
    { key: "nameAr", label: t("nameAr"), required: true },
    { key: "nameEn", label: t("nameEn"), required: true },
    { key: "address", label: t("address"), wide: true },
    { key: "phone", label: t("phone"), dir: "ltr" },
    { key: "email", label: t("email"), dir: "ltr" },
    { key: "website", label: t("website"), dir: "ltr" },
    { key: "taxId", label: t("taxId"), dir: "ltr" },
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
      <Async q={q}>
        {(s) => (
          <fieldset disabled={!owner} className="plain">
            <Card title={t("companyInfo")}>
              <EntityForm key={`c${JSON.stringify(s)}`} fields={company} initial={s} submitLabel={t("saveChanges")} onSubmit={save} />
            </Card>
            <Card title={t("rules")}>
              <EntityForm key={`r${JSON.stringify(s)}`} fields={rules} initial={s} submitLabel={t("saveChanges")} onSubmit={save} />
            </Card>
          </fieldset>
        )}
      </Async>
      <CashCategories base={base} canEdit={role === "owner" || role === "accountant"} />
    </>
  );
}

function CashCategories({ base, canEdit }: { base: string; canEdit: boolean }) {
  const { t } = useI18n();
  const q = useApi<Category[]>(`${base}/cash-categories`);
  const [adding, setAdding] = useState(false);
  const fields: Field[] = [
    { key: "name", label: t("name"), required: true },
    { key: "flow", label: t("flow"), type: "select", required: true, options: [{ value: "out", label: t("moneyOut") }, { value: "in", label: t("moneyIn") }] },
    { key: "pnlTreatment", label: t("treatment"), type: "select", required: true, options: ["operating_expense", "other_income", "inventory_cogs", "not_in_pnl"].map((v) => ({ value: v, label: t(v as Key) })) },
  ];
  return (
    <Card title={t("categories")} extra={canEdit && !adding && <button className="small" onClick={() => setAdding(true)}>{t("add")}</button>}>
      {adding && (
        <EntityForm fields={fields} submitLabel={t("create")} onCancel={() => setAdding(false)}
          onSubmit={async (v) => { await send(`${base}/cash-categories`, "POST", v); setAdding(false); q.reload(); }} />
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
          ]} />
        )}
      </Async>
    </Card>
  );
}
