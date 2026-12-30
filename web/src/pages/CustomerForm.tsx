import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { FreshForm } from "../components/drafts";
import { EntityForm, send, type Field } from "../components/form";
import { n } from "../format";
import { Async, Card, PageHead } from "../components/ui";
import { useI18n, type Key } from "../i18n";
import { useApi } from "../session";

type Geo = { regions: { id: string; name: string }[]; territories: { id: string; regionId: string; name: string }[]; bricks: { id: string; territoryId: string; code: string; rep: string | null }[] };

export const brickOptions = (g: Geo, t: (k: Key) => string) =>
  g.bricks.map((b) => {
    const te = g.territories.find((x) => x.id === b.territoryId);
    const re = g.regions.find((x) => x.id === te?.regionId);
    return { value: b.id, label: `${b.code} — ${re?.name ?? ""} / ${te?.name ?? ""}${b.rep ? ` (${b.rep})` : ` (${t("noRep")})`}` };
  }).sort((a, b) => a.label.localeCompare(b.label));

/** New customer (no :customerId) or edit an existing one. */
export function CustomerForm() {
  const { t } = useI18n();
  const { companyId, customerId } = useParams();
  const nav = useNavigate();
  const base = `/c/${companyId}`;
  const geo = useApi<Geo>(`${base}/geo`);
  const existing = useApi<{ customer: Record<string, any> }>(customerId ? `${base}/customers/${customerId}?from=2999-01-01` : null);
  const editing = !!customerId;
  const [confirmDel, setConfirmDel] = useState(false);
  const [delErr, setDelErr] = useState("");

  async function remove() {
    setDelErr("");
    try {
      await api(`${base}/customers/${customerId}`, { method: "DELETE", body: {} });
      nav("../customers", { replace: true });
    } catch (e) {
      const b = e instanceof ApiError ? e.body : null;
      if (b?.error === "in_use") {
        const parts = [
          b.invoices ? `${n(b.invoices)} ${t("nInvoices")}` : "",
          b.receipts ? `${n(b.receipts)} ${t("nReceipts")}` : "",
          b.returns ? `${n(b.returns)} ${t("nReturns")}` : "",
          b.openingBalance ? t("openingBalance") : "",
        ].filter(Boolean).join("، ");
        setDelErr(`${t("customerInUse")}${parts ? ` (${parts})` : ""}`);
      } else setDelErr(t("genericError"));
      setConfirmDel(false);
    }
  }

  return (
    <>
      <PageHead title={editing ? t("editCustomer") : t("newCustomer")} />
      <Async q={geo}>
        {(g) => {
          const fields: Field[] = [
            { key: "name", label: t("name"), required: true, wide: true },
            { key: "code", label: t("code"), hint: editing ? undefined : t("codeAuto") },
            { key: "type", label: t("type"), type: "select", required: true, options: ["pharmacy", "warehouse", "distributor", "hospital", "other"].map((v) => ({ value: v, label: t(v as Key) })) },
            { key: "brickId", label: t("brick"), type: "select", required: true, options: brickOptions(g, t), wide: true },
            { key: "phone", label: t("phone"), dir: "ltr" },
            { key: "address", label: t("address") },
            { key: "taxId", label: t("taxId"), dir: "ltr" },
            { key: "creditLimit", label: `${t("creditLimit")} (${t("egp")})`, type: "money", optional: true, hint: t("useDefault") },
            { key: "termsDays", label: t("terms"), type: "int", optional: true, hint: t("useDefault") },
            ...(editing ? [{ key: "active", label: t("active"), type: "checkbox" as const }] : [{ key: "openingBalance", label: `${t("openingBalance")} (${t("egp")})`, type: "money" as const, optional: true }]),
          ];
          if (editing && !existing.data) return null;
          const c = existing.data?.customer;
          const initial = c && {
            name: c.name, code: c.code, type: c.type, brickId: c.brick_id, phone: c.phone, address: c.address, taxId: c.tax_id,
            creditLimit: c.credit_limit, termsDays: c.terms_days, active: c.active,
          };
          return (
            <Card>
              <FreshForm><EntityForm fields={fields} initial={initial} submitLabel={editing ? t("saveChanges") : t("create")}
                onCancel={() => nav(-1)}
                draft={{ kind: "customer", refId: customerId, show: ["name"], onDelete: () => nav(editing ? `../customers/${customerId}` : "../customers", { replace: true }) }}
                extra={editing ? (confirmDel ? (
                  <span className="inline-form">
                    <span className="field-error">{t("confirmDeleteCustomer")}</span>
                    <button type="button" className="danger" onClick={remove}>{t("deleteCustomer")}</button>
                    <button type="button" onClick={() => setConfirmDel(false)}>{t("cancel")}</button>
                  </span>
                ) : (
                  <button type="button" className="danger" onClick={() => { setDelErr(""); setConfirmDel(true); }}>{t("deleteCustomer")}</button>
                )) : undefined}
                onSubmit={async (v, d) => {
                  if (editing) {
                    await send(`${base}/customers/${customerId}`, "PATCH", v, d);
                    nav(`../customers/${customerId}`, { replace: true });
                  } else {
                    const r = await send(`${base}/customers`, "POST", v, d) as { id: string };
                    nav(`../customers/${r.id}`, { replace: true });
                  }
                }} /></FreshForm>
              {delErr && <div className="field-error">{delErr}</div>}
            </Card>
          );
        }}
      </Async>
    </>
  );
}
