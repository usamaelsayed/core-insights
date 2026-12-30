import { useDeferredValue, useEffect, useState } from "react";
import { PrintButtons } from "../print";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, qs } from "../api";
import { DateInput } from "../components/DateInput";
import { draftDate, Drafts, FreshForm, itemsText, useDraft } from "../components/drafts";
import { VoidButton } from "../components/entry";
import { useFieldError } from "../components/form";
import { Async, Badge, Card, PageHead, Table, type Col } from "../components/ui";
import { date, n, today } from "../format";
import { useI18n } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";

type Row = { id: string; number: number; date: string; recipient: string; status: string; invoiceNumber: string | null; lines: number; qty: number };
type Line = { productId: string | null; item: string; qty: string };
type Note = { note: Record<string, any>; lines: { lineNo: number; item: string; qty: number }[] };

const WRITE = ["owner", "accountant", "sales_manager", "warehouse"];

/** Delivery notes: a numbered paper listing what was handed to whom. It does not move stock. */
export function DeliveryNotes() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const role = useCompany()?.role ?? "";
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const res = useApi<Row[]>(`/c/${companyId}/delivery-notes${qs({ q: dq })}`);
  const cols: Col<Row>[] = [
    { key: "number", label: t("dnNumber"), className: "strong" },
    { key: "recipient", label: t("dnRecipient") },
    { key: "date", label: t("date"), render: (r) => date(r.date) },
    { key: "lines", label: t("dnItems"), num: true },
    { key: "qty", label: t("qty"), num: true, render: (r) => n(r.qty) },
    { key: "invoiceNumber", label: t("invoice"), render: (r) => r.invoiceNumber ?? "—", className: "col-minor" },
    { key: "status", label: t("status"), render: (r) => (r.status === "void" ? <Badge value="void" /> : "") },
  ];
  return (
    <>
      <PageHead title={t("deliveryNotes")}>
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        {WRITE.includes(role) && <Link className="button primary" to="new">{t("newDeliveryNote")}</Link>}
      </PageHead>
      <p className="muted small">{t("dnHint")}</p>
      <Drafts kinds={["delivery_note"]} />
      <Async q={res}>{(rows) => <Table rows={rows} cols={cols} onRow={(r) => nav(r.id)} empty={t("dnEmpty")} />}</Async>
    </>
  );
}

const blank = (): Line => ({ productId: null, item: "", qty: "" });

export function NewDeliveryNote() {
  return <FreshForm><DeliveryNoteForm /></FreshForm>;
}

function DeliveryNoteForm() {
  const { t, lang } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const fromInvoice = params.get("invoice");
  const products = useApi<{ id: string; name: string; nameAr: string | null; active: number }[]>(`/c/${companyId}/products`);
  const [form, setForm] = useState({ date: today(), recipient: "", recipientAddress: "", recipientPhone: "", notes: "", invoiceId: "", invoiceNumber: "" });
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errText = useFieldError();
  const [ready, setReady] = useState(!fromInvoice);

  useEffect(() => {
    if (!fromInvoice) return;
    api<{ invoiceId: string; invoiceNumber: string; recipient: string; recipientAddress: string | null; recipientPhone: string | null; lines: { productId: string; item: string; qty: number }[] }>(
      `/c/${companyId}/delivery-notes-from-invoice/${fromInvoice}`,
    ).then((d) => {
      setForm((f) => ({ ...f, recipient: d.recipient, recipientAddress: d.recipientAddress ?? "", recipientPhone: d.recipientPhone ?? "", invoiceId: d.invoiceId, invoiceNumber: d.invoiceNumber }));
      setLines(d.lines.map((l) => ({ productId: l.productId, item: l.item, qty: String(l.qty) })));
    }).catch(() => undefined).finally(() => setReady(true));
  }, [companyId, fromInvoice]);

  const picked = lines.filter((l) => l.item.trim() || l.qty).length;
  const draft = useDraft({
    kind: "delivery_note", ready, filled: !!fromInvoice || picked > 0 || !!form.recipient.trim() || !!form.notes.trim(),
    title: [form.recipient, picked ? itemsText(lang, picked) : ""].filter(Boolean).join(" · "),
    form: { ...form, date: draftDate(form.date), lines },
    restore: ({ lines: ls, date: d, ...f }) => { setForm({ ...f, date: d ?? today() }); setLines(ls.length ? ls : [blank()]); },
    onDelete: () => nav("../delivery-notes", { replace: true }),
  });

  const names = new Map((products.data ?? []).flatMap((p) => [p.name, p.nameAr].filter(Boolean).map((x) => [x as string, p.id] as const)));
  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const save = async () => {
    setErr(null);
    setBusy(true);
    try {
      const body = {
        ...form,
        invoiceId: form.invoiceId || undefined,
        lines: lines.filter((l) => l.item.trim() || l.qty).map((l) => ({ productId: l.productId, item: l.item, qty: Number(l.qty) })),
      };
      const r = await api<{ id: string }>(`/c/${companyId}/delivery-notes`, { body, draft: await draft.claim() });
      draft.done();
      nav(`../delivery-notes/${r.id}`, { replace: true });
    } catch (e) {
      setErr(e instanceof ApiError && e.body?.fields ? [...new Set(Object.values(e.body.fields).map((x) => errText(x as string)))].join(" · ") : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title={t("newDeliveryNote")}>
        <button className="link" onClick={() => history.back()}>{t("back")}</button>
      </PageHead>
      {draft.bar}
      <Card>
        <div className="dn-form">
          <label>{t("dnRecipient")} *<input value={form.recipient} onChange={(e) => setForm({ ...form, recipient: e.target.value })} maxLength={200} /></label>
          <label>{t("date")} *<DateInput value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
          <label>{t("address")}<input value={form.recipientAddress} onChange={(e) => setForm({ ...form, recipientAddress: e.target.value })} maxLength={300} /></label>
          <label>{t("phone")}<input dir="ltr" value={form.recipientPhone} onChange={(e) => setForm({ ...form, recipientPhone: e.target.value })} maxLength={40} /></label>
        </div>
        {form.invoiceNumber && <p className="muted small">{t("dnFromInvoice")} #{form.invoiceNumber}</p>}
      </Card>
      <Card title={t("dnItems")}>
        <datalist id="dn-products">{(products.data ?? []).filter((p) => p.active).flatMap((p) => [p.name, p.nameAr].filter(Boolean).map((x) => <option key={`${p.id}-${x}`} value={x as string} />))}</datalist>
        <table className="dn-lines">
          <thead><tr><th>{t("dnSerial")}</th><th>{t("dnItem")}</th><th className="num">{t("qty")}</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td><input list="dn-products" value={l.item} placeholder={t("dnItemPh")} onChange={(e) => setLine(i, { item: e.target.value, productId: names.get(e.target.value) ?? null })} maxLength={200} /></td>
                <td className="num"><input inputMode="numeric" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value.replace(/[^\d٠-٩]/g, "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))) })} /></td>
                <td>{lines.length > 1 && <button type="button" className="tiny" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={t("cancel")}>✕</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className="small" onClick={() => setLines([...lines, blank()])}>+ {t("dnAddItem")}</button>
      </Card>
      <Card>
        <label className="block">{t("notes")}<textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={1000} /></label>
        {err && <div className="form-error">{err}</div>}
        <div className="toolbar"><button className="primary" disabled={busy} onClick={save}>{t("dnSave")}</button></div>
      </Card>
    </>
  );
}

/** Company header used on printed papers: logo, name and contact details. */
export function PrintHead({ d, title, number }: { d: Record<string, any>; title: string; number: string | number }) {
  const { lang } = useI18n();
  return (
    <header className="inv-head">
      <div className="inv-brand">
        {d.companyLogo && <img className="inv-logo" src={d.companyLogo} alt="" />}
        <div>
          <div className="inv-co">{lang === "ar" ? d.companyAr : d.companyEn}</div>
          {/* Each part keeps its own direction, so numbers and e-mails are never reversed inside Arabic text. */}
          {(d.companyAddress || d.companyPhone) && (
            <div className="muted">{d.companyAddress}{d.companyAddress && d.companyPhone && " · "}{d.companyPhone && <bdi dir="ltr">{d.companyPhone}</bdi>}</div>
          )}
          {(d.companyEmail || d.companyWebsite) && (
            <div className="muted nowrap">{[d.companyEmail, d.companyWebsite].filter(Boolean).map((x, k) => <span key={k}>{k > 0 && " · "}<bdi dir="ltr">{x}</bdi></span>)}</div>
          )}
          {d.companyTaxId && <div className="muted small">{lang === "ar" ? "رقم التسجيل الضريبي" : "Tax ID"}: <bdi dir="ltr">{d.companyTaxId}</bdi></div>}
          {d.companyReg && <div className="muted small">{lang === "ar" ? "السجل التجاري" : "Commercial register"}: <bdi dir="ltr">{d.companyReg}</bdi></div>}
        </div>
      </div>
      <div className="inv-title">
        <h1>{title}</h1>
        <div className="num">#{number}</div>
      </div>
    </header>
  );
}

export function DeliveryNoteView() {
  const { t } = useI18n();
  const { companyId, noteId } = useParams();
  const role = useCompany()?.role ?? "";
  const q = useApi<Note>(`/c/${companyId}/delivery-notes/${noteId}`);
  return (
    <Async q={q}>
      {({ note: d, lines }) => (
        <>
          <div className="page-head no-print">
            <button className="link" onClick={() => history.back()}>{t("back")}</button>
            <div className="toolbar">
              {["owner", "accountant"].includes(role) && d.status === "active" && <VoidButton path={`/c/${companyId}/delivery-notes/${noteId}/void`} onDone={q.reload} />}
              <PrintButtons primary />
            </div>
          </div>
          <article className="invoice">
            <PrintHead d={d} title={t("deliveryNote")} number={d.number} />
            {d.status === "void" && <p className="form-error">{t("void")}: {d.void_reason}</p>}
            <section className="inv-meta">
              <div>
                <div className="muted">{t("dnDeliveredTo")}</div>
                <b className="dn-to">{d.recipient}</b>
                {d.recipient_address && <div>{d.recipient_address}</div>}
                {d.recipient_phone && <div dir="ltr" className="inline">{d.recipient_phone}</div>}
              </div>
              <dl className="facts compact">
                <div><dt>{t("dnNumber")}</dt><dd>{d.number}</dd></div>
                <div><dt>{t("date")}</dt><dd>{date(d.date)}</dd></div>
                {d.invoiceNumber && <div><dt>{t("invoice")}</dt><dd>#{d.invoiceNumber}</dd></div>}
              </dl>
            </section>
            <table className="inv-lines">
              <thead><tr><th style={{ width: "3em" }}>{t("dnSerial")}</th><th>{t("dnItem")}</th><th className="num">{t("qty")}</th></tr></thead>
              <tbody>
                {lines.map((l) => <tr key={l.lineNo}><td>{l.lineNo}</td><td>{l.item}</td><td className="num">{n(l.qty)}</td></tr>)}
              </tbody>
              <tfoot><tr><td /><td><b>{t("total")}</b></td><td className="num"><b>{n(lines.reduce((s, l) => s + l.qty, 0))}</b></td></tr></tfoot>
            </table>
            {d.notes && <p>{d.notes}</p>}
            <section className="dn-sign">
              <div>
                <div className="strong">{t("dnReceiver")}</div>
                <div className="sign-line">{t("name")}:</div>
                <div className="sign-line">{t("dnSignature")}:</div>
                <div className="sign-line">{t("date")}:</div>
              </div>
              <div>
                <div className="strong">{t("dnDeliverer")}</div>
                <div className="sign-line">{t("name")}:</div>
                <div className="sign-line">{t("dnSignature")}:</div>
              </div>
            </section>
          </article>
        </>
      )}
    </Async>
  );
}
