// Income & expenses as an Excel workbook: the statement on the first sheet,
// then one sheet per month with every line behind it.

export type FlowCol = { key: string; name: string | null; total: number };
export type FlowMonth = { month: string; cells: Record<string, number>; inflow: number; outflow: number; net: number; balance: number };
export type Flow = { from: string; to: string; startDate: string; openingBalance: number; inCols: FlowCol[]; outCols: FlowCol[]; months: FlowMonth[]; inflow: number; outflow: number; net: number; closingBalance: number };
export type FlowLine = { date: string; flow: "in" | "out"; key: string; category: string | null; party: string | null; description: string | null; number: string | null; reference: string | null; method: string; rep: string | null; amount: number };

type Labels = Record<"title" | "period" | "month" | "opening" | "net" | "balance" | "total" | "in" | "out" | "date" | "category" | "party" | "description" | "reference" | "method" | "rep" | "back", string>;

export async function cashflowWorkbook(o: {
  flow: Flow; lines: FlowLine[]; rtl: boolean; company: string; labels: Labels;
  colName: (c: { key: string; name: string | null }) => string; monthName: (ym: string) => string; method: (m: string) => string;
}) {
  const { flow: f, labels: L } = o;
  // Both answers must tell the same story, month by month; an entry saved in between would split them.
  const sum = (m: string, flow: "in" | "out") => o.lines.filter((l) => l.date.startsWith(m) && l.flow === flow).reduce((s, l) => s + l.amount, 0);
  if (f.months.some((m) => sum(m.month, "in") !== m.inflow || sum(m.month, "out") !== m.outflow) || o.lines.reduce((s, l) => s + (l.flow === "in" ? l.amount : -l.amount), 0) !== f.net) throw new Error("totals_differ");

  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 0, visibility: "visible" }];
  const NUM = "#,##0.00;[Red](#,##0.00);-";
  const money = (v: number) => v / 100;
  const day = (d: string) => new Date(`${d}T00:00:00Z`);
  const letter = (n: number) => { let s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const fill = (argb: string) => ({ type: "pattern" as const, pattern: "solid" as const, fgColor: { argb } });
  const line = { style: "thin" as const, color: { argb: "FFD5DEDC" } };
  const GREEN = "FF0F766E", RED = "FF9F2D20", DARK = "FF123C38", SOFT = "FFE6F1EF";
  const paint = (c: import("exceljs").Cell, bg: string) => { c.fill = fill(bg); c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; };
  const sheetOf = (ym: string) => o.monthName(ym);
  const link = (name: string) => `#'${name}'!A1`;
  const page = { orientation: "landscape" as const, paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  const main = L.title;

  // ── The statement ──
  const s = wb.addWorksheet(main, { views: [{ rightToLeft: o.rtl, state: "frozen", xSplit: 1, ySplit: 5, showGridLines: false }], pageSetup: page });
  const cols = [...f.inCols.map((c) => ({ ...c, flow: "in" })), { key: "_in", name: null, total: f.inflow, flow: "in" }, ...f.outCols.map((c) => ({ ...c, flow: "out" })), { key: "_out", name: null, total: f.outflow, flow: "out" }];
  const inAt = 2 + f.inCols.length, outAt = inAt + 1 + f.outCols.length, netAt = outAt + 1, balAt = outAt + 2;
  s.columns = [{ width: 20 }, ...cols.map(() => ({ width: 17 })), { width: 17 }, { width: 17 }];
  s.getCell("A1").value = `${o.company} - ${L.title}`;
  s.getCell("A1").font = { bold: true, size: 15, color: { argb: GREEN } };
  s.getCell("A2").value = `${L.period}: ${f.from} - ${f.to}`;
  s.getCell("A3").value = L.opening; s.getCell("A3").font = { bold: true };
  s.getCell("B3").value = money(f.openingBalance); s.getCell("B3").numFmt = NUM; s.getCell("B3").font = { bold: true };
  const heads = [L.month, ...cols.map((c) => (c.key === "_in" ? `${L.total} ${L.in}` : c.key === "_out" ? `${L.total} ${L.out}` : o.colName(c))), L.net, L.balance];
  heads.forEach((h, i) => { const c = s.getCell(5, i + 1); c.value = h; paint(c, i > 0 && i <= cols.length ? (cols[i - 1].flow === "in" ? GREEN : RED) : DARK); });
  s.getRow(5).height = 34;
  const first = 6, last = 5 + f.months.length;
  f.months.forEach((m, i) => {
    const r = first + i;
    const name = s.getCell(r, 1);
    name.value = { text: o.monthName(m.month), hyperlink: link(sheetOf(m.month)) };
    name.font = { bold: true, color: { argb: GREEN }, underline: true };
    cols.forEach((c, j) => {
      const cell = s.getCell(r, j + 2);
      if (c.key === "_in") cell.value = { formula: f.inCols.length ? `SUM(B${r}:${letter(inAt - 1)}${r})` : "0", result: money(m.inflow) };
      else if (c.key === "_out") cell.value = { formula: f.outCols.length ? `SUM(${letter(inAt + 1)}${r}:${letter(outAt - 1)}${r})` : "0", result: money(m.outflow) };
      else cell.value = money(m.cells[c.key] ?? 0);
      if (c.key === "_in" || c.key === "_out") { cell.font = { bold: true }; cell.fill = fill(SOFT); }
    });
    s.getCell(r, netAt).value = { formula: `${letter(inAt)}${r}-${letter(outAt)}${r}`, result: money(m.net) };
    s.getCell(r, balAt).value = { formula: `${i ? `${letter(balAt)}${r - 1}` : "$B$3"}+${letter(netAt)}${r}`, result: money(m.balance) };
    s.getCell(r, balAt).font = { bold: true };
  });
  const tr = last + 1;
  s.getCell(tr, 1).value = L.total;
  for (let j = 2; j <= balAt; j++) {
    const v = j === netAt ? f.net : j === balAt ? f.closingBalance : cols[j - 2].total;
    s.getCell(tr, j).value = j === balAt ? { formula: `${letter(j)}${last}`, result: money(v) } : { formula: `SUM(${letter(j)}${first}:${letter(j)}${last})`, result: money(v) };
  }
  for (let r = first; r <= tr; r++) for (let j = 1; j <= balAt; j++) {
    const c = s.getCell(r, j);
    c.border = { top: line, bottom: line, left: line, right: line };
    if (j > 1) c.numFmt = NUM;
    if (r === tr) { c.font = { bold: true }; c.fill = fill(SOFT); }
  }

  // ── One sheet per month ──
  f.months.forEach((m, i) => {
    const ws = wb.addWorksheet(sheetOf(m.month), { views: [{ rightToLeft: o.rtl, state: "frozen", ySplit: 4, showGridLines: false }], pageSetup: { ...page, printTitlesRow: "4:4" } });
    ws.columns = [13, 24, 34, 40, 16, 16, 18, 16, 16, 17].map((width) => ({ width }));
    ws.getCell("A1").value = `${L.title} - ${o.monthName(m.month)}`;
    ws.getCell("A1").font = { bold: true, size: 14, color: { argb: GREEN } };
    ws.getCell("A2").value = { text: L.back, hyperlink: link(main) };
    ws.getCell("A2").font = { color: { argb: GREEN }, underline: true };
    [L.date, L.category, L.party, L.description, L.reference, L.method, L.rep, L.in, L.out, L.balance].forEach((h, j) => { const c = ws.getCell(4, j + 1); c.value = h; paint(c, j === 7 ? GREEN : j === 8 ? RED : DARK); });
    ws.getRow(4).height = 24;
    const open = i ? f.months[i - 1].balance : f.openingBalance;
    ws.getCell("A5").value = L.opening;
    ws.getCell("J5").value = money(open);
    let bal = open;
    const rows = o.lines.filter((l) => l.date.startsWith(m.month)).sort((a, b) => a.date.localeCompare(b.date) || (a.flow === b.flow ? 0 : a.flow === "in" ? -1 : 1));
    rows.forEach((l, k) => {
      const r = 6 + k;
      bal += l.flow === "in" ? l.amount : -l.amount;
      const vals = [day(l.date), o.colName({ key: l.key, name: l.category }), l.party ?? "", l.description ?? "", [l.number, l.reference].filter(Boolean).join(" / "), o.method(l.method), l.rep ?? "", l.flow === "in" ? money(l.amount) : null, l.flow === "out" ? money(l.amount) : null];
      vals.forEach((v, j) => { ws.getCell(r, j + 1).value = v; });
      ws.getCell(r, 10).value = { formula: `J${r - 1}+H${r}-I${r}`, result: money(bal) };
      for (let j = 1; j <= 10; j++) ws.getCell(r, j).alignment = { vertical: "middle", wrapText: j === 3 || j === 4 };
    });
    const end = 5 + rows.length, t = end + 1;
    ws.getCell(t, 1).value = L.total;
    ws.getCell(t, 8).value = { formula: `SUM(H6:H${end})`, result: money(m.inflow) };
    ws.getCell(t, 9).value = { formula: `SUM(I6:I${end})`, result: money(m.outflow) };
    ws.getCell(t, 10).value = { formula: `J${end}`, result: money(m.balance) };
    for (let r = 5; r <= t; r++) for (let j = 1; j <= 10; j++) {
      const c = ws.getCell(r, j);
      c.border = { top: line, bottom: line, left: line, right: line };
      if (j === 1 && r > 5 && r < t) c.numFmt = "yyyy-mm-dd";
      if (j >= 8) c.numFmt = NUM;
      if (r === 5 || r === t) { c.font = { bold: true }; c.fill = fill(SOFT); }
    }
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: end, column: 10 } };
  });
  return wb.xlsx.writeBuffer();
}

export function saveXlsx(buf: ArrayBuffer | import("exceljs").Buffer, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf as ArrayBuffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
