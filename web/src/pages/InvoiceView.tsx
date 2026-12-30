import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { PrintButtons } from "../print";
import { useStoreLabel } from "../components/stores";
import { Async, Badge } from "../components/ui";
import { date, egp, n } from "../format";
import { useI18n } from "../i18n";
import { VoidButton } from "../components/entry";
import { useCan, useCompany } from "../Layout";
import { PrintHead } from "./DeliveryNotes";
import { useApi } from "../session";

export type InvoiceLine = { lineNo: number; product: string; productAr?: string | null; batchNo: string; expiryDate: string; qty: number; unitPrice: number; discountBp: number; net: number; vat: number };

/** Arabic or usual product names on a printed paper. `missing`: products with no Arabic name yet. */
export function NamesPicker({ arabic, onChange, missing, busy }: { arabic: boolean; onChange: (arabic: boolean) => void; missing: string[]; busy?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="names-pick no-print">
      <div className="names-row" role="group" aria-label={t("printNames")}>
        <span>{t("printNames")}</span>
        <span className="names-opts">
          <button type="button" aria-pressed={!arabic} disabled={busy} onClick={() => arabic && onChange(false)}>{t("namesEn")}</button>
          <button type="button" aria-pressed={arabic} disabled={busy} onClick={() => !arabic && onChange(true)}>{t("namesAr")}</button>
        </span>
      </div>
      {arabic && missing.length > 0 && <p className="notice">{t("namesMissing")} <bdi>{[...new Set(missing)].join("، ")}</bdi></p>}
    </div>
  );
}

/** The same choice on a saved invoice or sample: kept with it at once. */
export function SavedNames({ path, arabic, lines, onDone }: { path: string; arabic: boolean; lines: InvoiceLine[]; onDone: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const change = async (to: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      await api(`${path}/names`, { method: "POST", body: { arabic: to } });
      onDone();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <NamesPicker arabic={arabic} onChange={change} busy={busy} missing={lines.filter((l) => !l.productAr).map((l) => l.product)} />
      {failed && <p className="form-error no-print">{t("namesFailed")}</p>}
    </>
  );
}

/** The items and totals, as printed on invoices and sample invoices. */
export function InvoiceLines({ lines, total, arabic = false, previous }: { lines: InvoiceLine[]; total: number; arabic?: boolean; previous?: number | null }) {
  const { t } = useI18n();
  const subtotal = lines.reduce((s, l) => s + l.net, 0);
  const vat = lines.reduce((s, l) => s + l.vat, 0);
  return (
    <>
      <table className="inv-lines cards">
        <thead>
          <tr>
            <th>#</th><th>{t("product")}</th><th>{t("batch")}</th><th>{t("expiry")}</th>
            <th className="num">{t("qty")}</th><th className="num">{t("unitPrice")}</th>
            <th className="num">{t("discount")}</th><th className="num">{t("net")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.lineNo}>
              <td className="line-no">{l.lineNo}</td><td className="line-product">{arabic && l.productAr ? <bdi>{l.productAr}</bdi> : l.product}</td>
              <td data-label={t("batch")}>{l.batchNo}</td><td data-label={t("expiry")}>{date(l.expiryDate)}</td>
              <td className="num" data-label={t("qty")}>{n(l.qty)}</td><td className="num" data-label={t("unitPrice")}>{egp(l.unitPrice)}</td>
              <td className="num" data-label={t("discount")}>{l.discountBp ? `${n(l.discountBp / 100)}%` : "—"}</td><td className="num" data-label={t("net")}>{egp(l.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="inv-totals">
        <div><span>{t("subtotal")}</span><span className="num">{egp(subtotal)}</span></div>
        {vat > 0 && <div><span>{t("vat")}</span><span className="num">{egp(vat)}</span></div>}
        <div className="grand"><span>{t("total")} ({t("egp")})</span><span className="num">{egp(total)}</span></div>
        {/* What the customer owed before this invoice, and with it. A minus is money in their favour. */}
        {previous != null && <div><span>{t(previous < 0 ? "prevCredit" : "prevBalance")}</span><span className="num">{egp(Math.abs(previous))}</span></div>}
        {!!previous && <div className="grand"><span>{t(total + previous < 0 ? "leftCredit" : "totalDue")} ({t("egp")})</span><span className="num">{egp(Math.abs(total + previous))}</span></div>}
      </div>
    </>
  );
}

/** Printable invoice. Uses the company's details from settings. */
export function InvoiceView() {
  const { t } = useI18n();
  const { companyId, invoiceId } = useParams();
  const can = useCan();
  const storeLabel = useStoreLabel();
  const role = useCompany()?.role ?? "";
  const q = useApi<{ invoice: Record<string, any>; lines: InvoiceLine[] }>(`/c/${companyId}/invoices/${invoiceId}`);

  return (
    <Async q={q}>
      {({ invoice: i, lines }) => {
        return (
          <>
            <div className="page-head no-print">
              <button className="link" onClick={() => history.back()}>{t("back")}</button>
              <div className="toolbar">
                {can.invoice && i.status === "posted" && <Link className="button" to={`../returns/new?invoice=${invoiceId}`}>{t("newReturn")}</Link>}
                {can.void && i.status === "posted" && !i.returns && <Link className="button" to="edit">{t("editInvoice")}</Link>}
                {can.void && i.status === "posted" && <VoidButton path={`/c/${companyId}/invoices/${invoiceId}/void`} onDone={q.reload} />}
                {["owner", "accountant", "sales_manager", "warehouse"].includes(role) && i.status === "posted" && <Link className="button" to={`../delivery-notes/new?invoice=${invoiceId}`}>{t("dnMake")}</Link>}
                <PrintButtons primary />
              </div>
            </div>
            {can.invoice && i.status === "posted" && <SavedNames path={`/c/${companyId}/invoices/${invoiceId}`} arabic={!!i.names_ar} lines={lines} onDone={q.reload} />}
            <article className="invoice">
              <PrintHead d={i} title={t("taxInvoice")} number={i.number} />
              {i.status !== "posted" && <Badge value={i.status} />}
              <section className="inv-meta">
                <div>
                  <div className="muted">{t("billTo")}</div>
                  <b>{i.customer}</b> <span className="muted">({i.customerCode})</span>
                  <div>{i.customerAddress}</div>
                  <div dir="ltr" className="inline">{i.customerPhone}</div>
                </div>
                <dl className="facts compact">
                  <div><dt>{t("date")}</dt><dd>{date(i.date)}</dd></div>
                  <div><dt>{t("dueDate")}</dt><dd>{date(i.due_date)}</dd></div>
                  <div className="no-print"><dt>{t("rep")}</dt><dd>{i.rep ?? "—"}</dd></div>
                  {i.store && <div className="no-print"><dt>{t("fromStore")}</dt><dd>{storeLabel({ name: i.store, kind: i.storeKind })}</dd></div>}
                  <div><dt>{t("brick")}</dt><dd>{[i.region, i.territory, i.brick].filter(Boolean).join(" / ") || "—"}</dd></div>
                </dl>
              </section>
              <InvoiceLines lines={lines} total={i.total} arabic={!!i.names_ar} previous={i.previousBalance} />
              {i.notes && <p className="muted">{i.notes}</p>}
              {i.void_reason && <p className="form-error">{t("void")}: {i.void_reason}</p>}
            </article>
          </>
        );
      }}
    </Async>
  );
}
