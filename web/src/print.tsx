import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useI18n } from "./i18n";

// Printouts: the stamp (printed on request) and the letterhead every printed page sits on.

export type PrintAssets = { stamp: string | null; letterhead: string | null; topMm: number; bottomMm: number };
const Ctx = createContext<PrintAssets | null>(null);
export const usePrintAssets = () => useContext(Ctx);

const FONTS = ["400 16px 'Cairo Variable'", "700 16px 'Cairo Variable'"];
const SAMPLE = "فاتورة Invoice 0123";
const loadFonts = () => Promise.all(FONTS.map((f) => document.fonts.load(f, SAMPLE))).catch(() => undefined);
const fontsLoaded = () => FONTS.every((f) => document.fonts.check(f, SAMPLE));

let unstamp: number | undefined;
export async function printPage(withStamp: boolean) {
  // Phones may refuse to print unless it happens right in the tap, so only wait
  // for a font that is really missing, and never for long on a slow connection.
  if (!fontsLoaded()) await Promise.race([loadFonts(), new Promise((r) => setTimeout(r, 1500))]);
  window.clearTimeout(unstamp);
  document.body.classList.toggle("with-stamp", withStamp);
  // Some phones say "printed" while the preview is still being drawn, so the
  // stamp stays on for a while after that. It never shows on screen.
  window.addEventListener("afterprint", () => {
    window.clearTimeout(unstamp);
    unstamp = window.setTimeout(() => document.body.classList.remove("with-stamp"), 60_000);
  }, { once: true });
  window.print();
}

/** "Print", and "Print with stamp" once the company has a stamp. */
export function PrintButtons({ primary }: { primary?: boolean }) {
  const { t } = useI18n();
  const a = usePrintAssets();
  // Have the print font ready before the button is pressed.
  useEffect(() => {
    void loadFonts();
    return () => document.body.classList.remove("with-stamp");
  }, []);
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
