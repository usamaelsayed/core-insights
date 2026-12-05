import { useParams } from "react-router-dom";
import { Async, Badge, Card, Kpi, PageHead, sum, Table } from "../components/ui";
import { date, egp, n } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";

type Batch = { id: string; product: string; batchNo: string; expiryDate: string; onHand: number; unitCost: number | null; salePrice: number; value: number | null; daysToExpiry: number; status: string };
type Product = { id: string; name: string; reorderLevel: number; onHand: number; avgMonthly: number; monthsCover: number | null; status: string };

export function Inventory() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const q = useApi<{ batches: Batch[]; products: Product[] }>(`/c/${companyId}/inventory`);

  return (
    <>
      <PageHead title={t("inventory")} />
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
                  { key: "monthsCover", label: t("monthsCover"), num: true, render: (p) => n(p.monthsCover) },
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
                ]} />
              </Card>
            </>
          );
        }}
      </Async>
    </>
  );
}
