import { useNavigate, useParams } from "react-router-dom";
import { EntityForm, send, type Field } from "../components/form";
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
              <EntityForm fields={fields} initial={initial} submitLabel={editing ? t("saveChanges") : t("create")}
                onCancel={() => nav(-1)}
                onSubmit={async (v) => {
                  if (editing) {
                    await send(`${base}/customers/${customerId}`, "PATCH", v);
                    nav(`../customers/${customerId}`, { replace: true });
                  } else {
                    const r = await send(`${base}/customers`, "POST", v) as { id: string };
                    nav(`../customers/${r.id}`, { replace: true });
                  }
                }} />
            </Card>
          );
        }}
      </Async>
    </>
  );
}
