// CRM rules: the classification matrix and field settings, spreading a month's
// visits over working days, and the distance check for visit locations.

export type Potential = "A" | "B" | "C";
export type Loyalty = "writer" | "trial" | "non";
export const POTENTIALS: Potential[] = ["A", "B", "C"];
export const LOYALTIES: Loyalty[] = ["writer", "trial", "non"];

export type CrmSettings = {
  matrix: Record<Potential, Record<Loyalty, number>>; // visits per month
  potentialA: number;     // patients a day for A (and above)
  potentialB: number;     // patients a day for B (and above); below = C
  specialties: string[];  // the company's target specialties; empty = any
  lateDays: number;       // a visit may be logged this many days late
  radiusM: number;        // a visit farther than this from the doctor's spot is flagged
  maxProducts: number;    // products discussed per visit
  planOpensDay: number;   // from when plans were monthly; no longer used
  /** Who approves new doctors: the nearest manager at this position's rank or above; null = the direct manager. Unset = the "مدير منطقة" position. */
  doctorApprover?: string | null;
};

export const CRM_DEFAULTS: CrmSettings = {
  matrix: {
    A: { writer: 4, trial: 4, non: 2 },
    B: { writer: 2, trial: 2, non: 1 },
    C: { writer: 1, trial: 1, non: 1 },
  },
  potentialA: 30,
  potentialB: 15,
  specialties: ["ممارس عام", "باطنة", "نساء وتوليد", "جلدية", "أطفال", "عظام", "أنف وأذن", "مخ وأعصاب", "قلب", "أسنان"],
  lateDays: 1,
  radiusM: 300,
  maxProducts: 3,
  planOpensDay: 20,
};

export async function crmSettings(db: D1Database, co: string): Promise<CrmSettings> {
  const row = await db.prepare("SELECT data FROM crm_settings WHERE company_id = ?").bind(co).first<{ data: string }>();
  if (!row) return CRM_DEFAULTS;
  try {
    const d = JSON.parse(row.data);
    return { ...CRM_DEFAULTS, ...d, matrix: { ...CRM_DEFAULTS.matrix, ...(d.matrix ?? {}) } };
  } catch {
    return CRM_DEFAULTS;
  }
}

const intIn = (x: unknown, min: number, max: number) => typeof x === "number" && Number.isInteger(x) && x >= min && x <= max;

/** Validates a full settings object from the owner's form. */
export function cleanCrmSettings(b: any): { value?: CrmSettings; errors: Record<string, string> } {
  const e: Record<string, string> = {};
  const matrix = {} as CrmSettings["matrix"];
  for (const p of POTENTIALS) {
    matrix[p] = {} as Record<Loyalty, number>;
    for (const l of LOYALTIES) {
      const n = b?.matrix?.[p]?.[l];
      if (!intIn(n, 0, 12)) e[`matrix.${p}.${l}`] = "invalid_number";
      else matrix[p][l] = n;
    }
  }
  if (!intIn(b?.potentialA, 1, 500)) e.potentialA = "invalid_number";
  if (!intIn(b?.potentialB, 0, 499) || b.potentialB >= b?.potentialA) e.potentialB = "invalid_number";
  const sp = b?.specialties;
  if (!Array.isArray(sp) || sp.length > 60 || !sp.every((x: unknown) => typeof x === "string" && x.trim() && x.trim().length <= 60)) e.specialties = "invalid";
  if (!intIn(b?.lateDays, 0, 7)) e.lateDays = "invalid_number";
  if (!intIn(b?.radiusM, 50, 5000)) e.radiusM = "invalid_number";
  if (!intIn(b?.maxProducts, 1, 10)) e.maxProducts = "invalid_number";
  if (!intIn(b?.planOpensDay, 1, 28)) e.planOpensDay = "invalid_number";
  const da = b?.doctorApprover;
  if (!(da == null || (typeof da === "string" && /^[0-9a-f-]{36}$/.test(da)))) e.doctorApprover = "invalid";
  if (Object.keys(e).length) return { errors: e };
  return {
    errors: e,
    value: {
      matrix, potentialA: b.potentialA, potentialB: b.potentialB,
      specialties: [...new Set((sp as string[]).map((s) => s.trim()))],
      lateDays: b.lateDays, radiusM: b.radiusM, maxProducts: b.maxProducts, planOpensDay: b.planOpensDay,
      doctorApprover: da ?? null,
    },
  };
}

/** Visits a month for a doctor of this class. */
export const required = (s: CrmSettings, p: string, l: string) => s.matrix[p as Potential]?.[l as Loyalty] ?? 0;

/**
 * Spreads each doctor's visits evenly over the month's working days, A doctors
 * first, each visit going to the least busy day near its ideal spot.
 */
export function spreadPlan(days: string[], doctors: { id: string; potential: string; visits: number }[]) {
  const n = days.length;
  const load = new Array(n).fill(0);
  const out: { doctorId: string; date: string }[] = [];
  if (!n) return out;
  const order = [...doctors].sort((a, b) => a.potential.localeCompare(b.potential) || b.visits - a.visits);
  order.forEach((d, k) => {
    const v = Math.min(d.visits, n);
    if (!v) return;
    const gap = n / v;
    const offset = (k * 0.618) % 1; // staggers doctors so they don't all land on day 1
    const used = new Set<number>();
    for (let i = 0; i < v; i++) {
      const ideal = Math.min(n - 1, Math.floor((i + offset) * gap));
      const lo = Math.max(0, Math.floor(i * gap));
      const hi = Math.min(n - 1, Math.max(lo, Math.ceil((i + 1) * gap) - 1));
      let best = -1;
      for (let j = lo; j <= hi; j++) {
        if (used.has(j)) continue;
        if (best < 0 || load[j] < load[best] || (load[j] === load[best] && Math.abs(j - ideal) < Math.abs(best - ideal))) best = j;
      }
      if (best < 0) continue;
      used.add(best);
      load[best]++;
      out.push({ doctorId: d.id, date: days[best] });
    }
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Metres between two points. */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

export const isMonth = (m: unknown): m is string => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export const monthOf = (d: string) => d.slice(0, 7);
export function lastDay(month: string) {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}
export function addMonths(month: string, k: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return d.toISOString().slice(0, 7);
}
export function addDays(date: string, k: number) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
}
/** The Saturday that starts this date's week. */
export const weekStart = (date: string) => addDays(date, -((new Date(date + "T00:00:00Z").getUTCDay() + 1) % 7));
/** The same in SQL, for a date column. */
export const weekSql = (col: string) => `date(${col}, '-' || ((strftime('%w', ${col}) + 1) % 7) || ' days')`;
