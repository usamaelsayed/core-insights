import { useState } from "react";
import { api, ApiError } from "../api";
import { egp, n } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";
import { Async, Badge, Card, Table } from "./ui";
import { ask } from "./dialog";

export type StoreKind = "main" | "branch" | "rep" | "transit";
export type Store = { id: string; name: string; kind: StoreKind; repId: string | null; active: number; units: number; value: number | null; pending: number; inReach: boolean };

export const mainStoreId = (companyId: string) => `main-${companyId}`;

/** The stores of the company (staff only), each with the units it holds. */
export const useStores = (base: string) => useApi<Store[]>(`${base}/stores`);

/** "Main store", a branch's name, or "Rep: Ahmed". */
export function useStoreLabel() {
  const { t } = useI18n();
  return (s: Pick<Store, "name" | "kind">) => (s.kind === "rep" ? `${t("repStock")}: ${s.name}` : s.kind === "transit" ? t("inTransit") : s.name);
}

/**
 * Pick a store. Hidden when the company has only one store to choose from
 * (then the main store is used), unless `allLabel` offers "all stores".
 */
export function StorePicker({ stores, kinds, value, onChange, allLabel, label }: {
  stores: Store[] | undefined;
  kinds: StoreKind[];
  value: string;
  onChange: (id: string) => void;
  allLabel?: string;
  label?: string;
}) {
  const { t } = useI18n();
  const storeLabel = useStoreLabel();
  const options = (stores ?? []).filter((s) => s.active && s.inReach && kinds.includes(s.kind));
  if (!allLabel && options.length < 2) return null;
  return (
    <label>
      {label ?? t("store")}{" "}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {allLabel && <option value="">{allLabel}</option>}
        {options.map((s) => (
          <option key={s.id} value={s.id}>{storeLabel(s)}{s.kind !== "main" ? ` (${n(s.units)})` : ""}</option>
        ))}
      </select>
    </label>
  );
}

/** Settings › Sales: the main store, branches (add, rename, switch off) and the reps' stock. */
export function StoresSettings({ base, canEdit }: { base: string; canEdit: boolean }) {
  const { t } = useI18n();
  const storeLabel = useStoreLabel();
  const q = useStores(base);
  const [name, setName] = useState("");
  const [err, setErr] = useState("");

  async function run(fn: () => Promise<unknown>) {
    setErr("");
    try {
      await fn();
      q.reload();
    } catch (e) {
      const code = e instanceof ApiError ? e.body?.problems?.[0]?.code : null;
      setErr(code === "store_not_empty" ? t("storeNotEmpty") : t("genericError"));
    }
  }
  const rename = async (s: Store) => {
    const v = await ask.prompt(t("storeName"), { value: s.name, required: true });
    if (v && v.trim() && v !== s.name) run(() => api(`${base}/stores/${s.id}`, { method: "PATCH", body: { name: v.trim() } }));
  };

  return (
    <Card title={t("stores")}>
      <p className="muted small">{t("storesHint")}</p>
      <Async q={q}>
        {(rows) => (
          <Table rows={rows.filter((s) => s.kind !== "transit")} cols={[
            { key: "name", label: t("store"), className: "strong", render: (s) => storeLabel(s) },
            { key: "kind", label: t("type"), render: (s) => t(s.kind === "main" ? "mainStore" : s.kind === "branch" ? "branch" : "repStock") },
            { key: "units", label: t("units"), num: true, render: (s) => n(s.units) },
            { key: "active", label: t("status"), render: (s) => <Badge value={s.active ? "active" : "inactive"} /> },
            ...(canEdit ? [{
              key: "x", label: "", render: (s: Store) => s.kind === "rep" ? null : (
                <span className="row-actions">
                  <button className="small" onClick={() => rename(s)}>{t("rename")}</button>
                  {s.kind === "branch" && (
                    <button className="small" onClick={() => run(() => api(`${base}/stores/${s.id}`, { method: "PATCH", body: { active: !s.active } }))}>
                      {s.active ? t("deactivate") : t("activate")}
                    </button>
                  )}
                </span>
              ),
            }] : []),
          ]} />
        )}
      </Async>
      {canEdit && (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) run(async () => { await api(`${base}/stores`, { body: { name: name.trim() } }); setName(""); }); }}>
          <input placeholder={t("newBranchName")} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          <button disabled={!name.trim()}>{t("addBranch")}</button>
        </form>
      )}
      {err && <div className="form-error">{err}</div>}
    </Card>
  );
}

/** Units and value held in each store, for the inventory page. */
export function StoresSummary({ stores }: { stores: Store[] }) {
  const { t } = useI18n();
  const storeLabel = useStoreLabel();
  const showValue = stores.some((s) => s.value != null);
  return (
    <Card title={t("stockByStore")}>
      <Table rows={stores.filter((s) => s.units !== 0 || s.pending > 0 || s.kind !== "rep")} cols={[
        { key: "name", label: t("store"), className: "strong", render: (s) => storeLabel(s) },
        { key: "units", label: t("units"), num: true, render: (s) => n(s.units) },
        ...(showValue ? [{ key: "value", label: t("value"), num: true, render: (s: Store) => egp(s.value) }] : []),
        { key: "pending", label: t("awaitingAcceptance"), num: true, render: (s) => (s.pending ? <Badge value="pending" label={n(s.pending)} /> : "") },
      ]} />
    </Card>
  );
}
