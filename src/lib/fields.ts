// Declarative validation for create/edit forms. Each field maps a JSON key to a
// column and a check; the result is either column values or per-field errors.

export type Check = (v: unknown) => { ok: true; value: unknown } | { ok: false; error: string };

const ok = (value: unknown) => ({ ok: true as const, value });
const bad = (error: string) => ({ ok: false as const, error });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export const v = {
  text: (max = 200): Check => (x) => {
    if (typeof x !== "string" || !x.trim()) return bad("required");
    return x.trim().length > max ? bad("too_long") : ok(x.trim());
  },
  optText: (max = 200): Check => (x) => {
    if (x == null || (typeof x === "string" && !x.trim())) return ok(null);
    if (typeof x !== "string") return bad("invalid");
    return x.trim().length > max ? bad("too_long") : ok(x.trim());
  },
  int: (min: number, max: number): Check => (x) =>
    typeof x === "number" && Number.isInteger(x) && x >= min && x <= max ? ok(x) : bad("invalid_number"),
  optInt: (min: number, max: number): Check => (x) =>
    x == null || x === "" ? ok(null) : typeof x === "number" && Number.isInteger(x) && x >= min && x <= max ? ok(x) : bad("invalid_number"),
  date: (): Check => (x) => (typeof x === "string" && ISO.test(x) && !Number.isNaN(Date.parse(x)) ? ok(x) : bad("invalid_date")),
  optDate: (): Check => (x) => (x == null || x === "" ? ok(null) : typeof x === "string" && ISO.test(x) ? ok(x) : bad("invalid_date")),
  oneOf: (...opts: string[]): Check => (x) => (typeof x === "string" && opts.includes(x) ? ok(x) : bad("invalid_choice")),
  bool: (): Check => (x) => (typeof x === "boolean" ? ok(x ? 1 : 0) : bad("invalid")),
  id: (): Check => (x) => (typeof x === "string" && /^[0-9a-f-]{36}$/.test(x) ? ok(x) : bad("required")),
  optId: (): Check => (x) => (x == null || x === "" ? ok(null) : typeof x === "string" && /^[0-9a-f-]{36}$/.test(x) ? ok(x) : bad("invalid")),
};

export type Spec = Record<string, { col: string; check: Check }>;

/**
 * mode "create": every key in the spec is read (missing → check decides).
 * mode "update": only keys present in the body are read.
 */
export function readFields(body: Record<string, unknown> | null, spec: Spec, mode: "create" | "update") {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [key, f] of Object.entries(spec)) {
    if (mode === "update" && !(body && key in body)) continue;
    const r = f.check(body?.[key]);
    if (r.ok) values[f.col] = r.value;
    else errors[key] = r.error;
  }
  return { values, errors, empty: Object.keys(values).length === 0 };
}

/** "UPDATE t SET a = ?, b = ? WHERE company_id = ? AND id = ?" for the given values. */
export function updateStmt(db: D1Database, table: string, values: Record<string, unknown>, companyId: string, id: string) {
  const cols = Object.keys(values);
  return db
    .prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE company_id = ? AND id = ?`)
    .bind(...cols.map((c) => values[c] as string | number | null), companyId, id);
}

export function insertStmt(db: D1Database, table: string, values: Record<string, unknown>) {
  const cols = Object.keys(values);
  return db
    .prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .bind(...cols.map((c) => values[c] as string | number | null));
}

/** Turns a SQLite UNIQUE error into a friendly field error, or rethrows. */
export function uniqueError(e: unknown, map: Record<string, string>): Record<string, string> {
  const msg = String(e);
  if (!msg.includes("UNIQUE")) throw e;
  for (const [col, field] of Object.entries(map)) if (msg.includes(`.${col}`)) return { [field]: "already_used" };
  return { _: "already_used" };
}
