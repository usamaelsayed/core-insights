import { useParams } from "react-router-dom";
import { Drafts, FreshForm, useFormParam } from "../components/drafts";
import { EntityForm, send, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { egp, n } from "../format";
import { useI18n } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";

type Product = { id: string; sku: string; name: string; nameAr: string | null; pack: string | null; etaItemCode: string | null; vatBp: number | null; reorderLevel: number | null; listPrice: number; active: number; onHand: number; batches: number };

export function Products() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const canEdit = role === "owner" || role === "accountant";
  const base = `/c/${companyId}`;
  const q = useApi<Product[]>(`${base}/products`);
  const [form, setForm] = useFormParam();
  const editing = !canEdit || !form ? null : form === "new" ? "new" as const : q.data?.find((p) => p.id === form) ?? null;

  const fields: Field[] = [
    { key: "name", label: t("name"), required: true, wide: true },
    { key: "nameAr", label: t("productNameAr"), wide: true, hint: t("productNameArHint") },
    { key: "sku", label: t("sku"), required: true, dir: "ltr" },
    { key: "pack", label: t("pack") },
    { key: "listPrice", label: `${t("listPrice")} (${t("egp")})`, type: "money", optional: true },
    { key: "reorderLevel", label: t("reorderLevel"), type: "int", optional: true, hint: t("useDefault") },
    { key: "vatBp", label: t("vatRate"), type: "pct", optional: true, hint: t("useDefault") },
    { key: "etaItemCode", label: t("etaCode"), dir: "ltr" },
    ...(editing && editing !== "new" ? [{ key: "active", label: t("active"), type: "checkbox" as const }] : []),
  ];

  return (
    <>
      <PageHead title={t("products")}>
        {canEdit && !editing && <button className="primary" onClick={() => setForm("new")}>{t("newProduct")}</button>}
      </PageHead>
      {editing && (
        <Card title={editing === "new" ? t("newProduct") : `${t("edit")}: ${editing.name}`}>
          <FreshForm><EntityForm key={editing === "new" ? "new" : editing.id} fields={fields} initial={editing === "new" ? undefined : editing}
            submitLabel={editing === "new" ? t("create") : t("saveChanges")} onCancel={() => setForm(null)}
            draft={{ kind: "product", refId: editing === "new" ? undefined : editing.id, show: ["name"], onDelete: () => setForm(null) }}
            onSubmit={async (v, d) => {
              if (editing === "new") await send(`${base}/products`, "POST", v, d);
              else await send(`${base}/products/${editing.id}`, "PATCH", v, d);
              setForm(null);
              q.reload();
            }} /></FreshForm>
        </Card>
      )}
      {canEdit && <Drafts kinds={["product"]} />}
      <Async q={q}>
        {(rows) => (
          <Table rows={rows} onRow={canEdit ? (r) => setForm(r.id) : undefined} cols={[
            { key: "sku", label: t("sku"), className: "muted" },
            { key: "name", label: t("name"), className: "strong", render: (r) => <>{r.name}{r.nameAr && <div className="muted small" dir="auto">{r.nameAr}</div>}</> },
            { key: "pack", label: t("pack"), render: (r) => r.pack ?? "" },
            { key: "listPrice", label: t("listPrice"), num: true, render: (r) => (r.listPrice ? egp(r.listPrice) : "—") },
            { key: "vatBp", label: t("vatRate"), num: true, render: (r) => (r.vatBp == null ? <span className="muted">—</span> : `${n(r.vatBp / 100)}%`) },
            { key: "reorderLevel", label: t("reorderLevel"), num: true, render: (r) => (r.reorderLevel == null ? "—" : n(r.reorderLevel)) },
            { key: "batches", label: t("batchesCount"), num: true },
            { key: "onHand", label: t("onHand"), num: true, render: (r) => n(r.onHand) },
            { key: "active", label: t("status"), render: (r) => <Badge value={r.active ? "active" : "inactive"} /> },
          ]} />
        )}
      </Async>
    </>
  );
}
