import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useI18n } from "./i18n";

// Printouts: the stamp (printed on request) and the letterhead every printed page sits on.

export type PrintAssets = { stamp: string | null; letterhead: string | null; topMm: number; bottomMm: number };
const Ctx = createContext<PrintAssets | null>(null);
export const usePrintAssets = () => useContext(Ctx);

/** Waits for the print font, so the first print does not fall back to another font. */
async function fontsReady() {
  try {
    await Promise.all(["400 16px 'Cairo Variable'", "700 16px 'Cairo Variable'"].map((f) => document.fonts.load(f, "فاتورة Invoice 0123")));
  } catch {
    /* print with what there is */
  }
}

export async function printPage(withStamp: boolean) {
  await fontsReady();
  document.body.classList.toggle("with-stamp", withStamp);
  const done = () => { document.body.classList.remove("with-stamp"); window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  window.print();
}

/** "Print", and "Print with stamp" once the company has a stamp. */
export function PrintButtons({ primary }: { primary?: boolean }) {
  const { t } = useI18n();
  const a = usePrintAssets();
  return (
    <>
      <button className={primary ? "primary" : undefined} onClick={() => printPage(false)}>{t("print")}</button>
      {a?.stamp && <button className={primary ? "primary" : undefined} onClick={() => printPage(true)}>{t("printWithStamp")}</button>}
    </>
  );
}

/**
 * Wraps every page. On paper: the letterhead fills each page behind the content,
 * the content keeps clear of its top and bottom on every page, and the stamp
 * follows the content when asked for. On screen it changes nothing.
 */
export function PrintFrame({ assets, children }: { assets: PrintAssets | null; children: ReactNode }) {
  const lh = assets?.letterhead;
  useEffect(() => {
    document.body.classList.toggle("has-letterhead", !!lh);
    return () => document.body.classList.remove("has-letterhead");
  }, [lh]);
  return (
    <Ctx.Provider value={assets}>
      {lh && (
        <>
          {/* @page cannot depend on a class, so the paper margin is set only while a letterhead exists. */}
          <style>{"@media print { @page { size: A4; margin: 0; } }"}</style>
          <img className="print-letterhead" src={lh} alt="" />
        </>
      )}
      {/* Laid out as a table on paper only, so the top and bottom spaces repeat on every page. */}
      <div className="print-frame">
        {lh && <div className="pf-head"><div className="pf-cell"><div style={{ height: `${assets!.topMm}mm` }} /></div></div>}
        <div className="pf-body"><div className="pf-row"><div className="pf-cell">
          {children}
          {assets?.stamp && <img className="print-stamp" src={assets.stamp} alt="" />}
        </div></div></div>
        {lh && <div className="pf-foot"><div className="pf-cell"><div style={{ height: `${assets!.bottomMm}mm` }} /></div></div>}
      </div>
    </Ctx.Provider>
  );
}
