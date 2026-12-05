// Amounts arrive in piastres (1 EGP = 100). Digits are always Western.
const money2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const num = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

export const egp = (p: number | null | undefined, decimals = true) =>
  p == null ? "—" : (decimals ? money2 : money0).format(p / 100);
export const egpShort = (p: number) => {
  const v = p / 100;
  if (Math.abs(v) >= 1_000_000) return `${num.format(v / 1_000_000)}M`;
  if (Math.abs(v) >= 1_000) return `${num.format(v / 1_000)}K`;
  return money0.format(v);
};
export const n = (v: number | null | undefined) => (v == null ? "—" : num.format(v));
export const pct = (v: number | null | undefined) => (v == null ? "—" : `${num.format(v * 100)}%`);
export const date = (d: string | null | undefined) => (d ? d.slice(0, 10) : "—");
export const today = () => new Date().toISOString().slice(0, 10);
export const yearStart = () => `${new Date().getFullYear()}-01-01`;
