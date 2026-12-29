import { useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { ask } from "../components/dialog";
import { StorePicker, StoresSummary, useStores } from "../components/stores";
import { Async, Badge, Card, Kpi, PageHead, sum, Table } from "../components/ui";
import { date, egp, n } from "../format";
import { useI18n, useProblems } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";

type Batch = { id: string; product: string; batchNo: string; expiryDate: string; onHand: number; unitCost: number | null; salePrice: number; value: number | null; daysToExpiry: number; status: string };
type Product = { id: string; name: string; reorderLevel: number; onHand: number; avgMonthly: number; isNew: boolean; monthsCover: number | null; status: string };

export function Inventory() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const stores = useStores(`/c/${companyId}`);
  const [storeId, setStoreId] = useState("");
  const q = useApi<{ batches: Batch[]; products: Product[] }>(`/c/${companyId}/inventory${storeId ? `?storeId=${encodeURIComponent(storeId)}` : ""}`);
  const problemText = useProblems();
  const canFix = ["owner", "accountant"].includes(useCompany()?.role ?? "");
  async function fixNumber(b: Batch) {
    const batchNo = (await ask.prompt(`${b.product}\n${t("batchNumberAsk")}`, { value: b.batchNo, required: true, okLabel: t("save") }))?.trim();
    if (!batchNo || batchNo === b.batchNo) return;
    try {
      await api(`/c/${companyId}/batches/${b.id}/number`, { body: { batchNo } });
      q.reload();
    } catch (e) {
      ask.alert(e instanceof ApiError && e.body?.problems ? problemText(e.body.problems).join(" · ") : t("genericError"));
    }
  }
  const multi = (stores.data ?? []).filter((s) => s.kind !== "transit").length > 1 || (stores.data ?? []).some((s) => s.kind === "transit");

  return (
    <>
      <PageHead title={t("inventory")}>
        {multi && <StorePicker stores={stores.data} kinds={["main", "branch", "rep", "transit"]} value={storeId} onChange={setStoreId} allLabel={t("allStores")} />}
      </PageHead>
      {multi && !storeId && stores.data && <StoresSummary stores={stores.data} />}
      <Async q={q}>
        {(d) => {
          const showCost = d.batches.some((b) => b.unitCost != null);
          return (
            <>
              <div className="kpis">
                <Kpi label={t("onHand")} value={n(sum(d.batches, (b) => b.onHand))} sub={t("units")} />
                {showCost && <Kpi label={t("stockValue")} value={egp(sum(d.batches, (b) => b.value), false)} sub={t("egp")} />}
                <Kpi label={t("expiring")} value={n(d.batches.filter((b) => ["expiring", "critical"].includes(b.status)).length)} sub={t("batches")} tone="warn" />
                <Kpi label={t("reorder")} value={n(d.products.filter((p) => p.status !== "ok").length)} tone="warn" />
              </div>
              <Card title={t("product")}>
                <Table rows={d.products} cols={[
                  { key: "name", label: t("product"), className: "strong" },
                  { key: "onHand", label: t("onHand"), num: true, render: (p) => n(p.onHand) },
                  { key: "reorderLevel", label: t("reorderLevel"), num: true, render: (p) => n(p.reorderLevel) },
                  { key: "avgMonthly", label: t("avgMonthly"), num: true, render: (p) => n(p.avgMonthly) },
                  { key: "monthsCover", label: t("monthsCover"), num: true, render: (p) => (p.isNew && p.monthsCover != null ? <>{n(p.monthsCover)} <span className="badge" title={t("in_s_newHint")}>{t("in_s_new")}</span></> : n(p.monthsCover)) },
                  { key: "status", label: t("status"), render: (p) => <Badge value={p.status} /> },
                ]} />
              </Card>
              <Card title={t("batches")}>
                <Table rows={d.batches} cols={[
                  { key: "product", label: t("product"), className: "strong" },
                  { key: "batchNo", label: t("batch") },
                  { key: "expiryDate", label: t("expiry"), render: (b) => date(b.expiryDate) },
                  { key: "daysToExpiry", label: t("daysToExpiry"), num: true },
                  { key: "onHand", label: t("onHand"), num: true, render: (b) => n(b.onHand), total: (rs) => n(sum(rs, (b) => b.onHand)) },
                  { key: "salePrice", label: t("salePrice"), num: true, render: (b) => egp(b.salePrice) },
                  ...(showCost ? [
                    { key: "unitCost", label: t("unitCost"), num: true, render: (b: Batch) => egp(b.unitCost) },
                    { key: "value", label: t("value"), num: true, render: (b: Batch) => egp(b.value), total: (rs: Batch[]) => egp(sum(rs, (b) => b.value)) },
                  ] : []),
                  { key: "status", label: t("status"), render: (b) => <Badge value={b.status} /> },
                  ...(canFix ? [{ key: "x", label: "", render: (b: Batch) => <button type="button" className="small" onClick={() => fixNumber(b)}>{t("batchNumberFix")}</button> }] : []),
                ]} />
              </Card>
            </>
          );
        }}
      </Async>
    </>
  );
}
