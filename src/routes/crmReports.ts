import { Hono, type Context } from "hono";
import { crmSettings, isMonth, lastDay, monthOf, required } from "../lib/crm";
import { settingsOn, workingDays } from "../lib/payroll";
import { employeeScope } from "../lib/scope";
import type { AppEnv } from "../types";
import { myEmployee } from "./nas";

/**
 * CRM reports for following up visits and doctors. A rep sees only their own
 * numbers; a manager sees the field people below them (one rep at a time or
 * all together); everyone else sees the whole company. Doctors follow the same
 * map: a chosen rep's areas, or every area the member can see.
 */
export const crmReports = new Hono<AppEnv>();

type C = Context<AppEnv>;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
const inList = (ids: string[]) => (ids.length ? ids.map((i) => `'${i.replace(/'/g, "''")}'`).join(",") : "''");
const KINDS = ["overview", "daily", "frequency", "plan", "notSeen", "coverage", "products", "samples", "loyalty", "quality", "coaching"] as const;
type Kind = (typeof KINDS)[number];

/** Field people the member can see, the ones chosen, and the doctors' areas. */
async function frame(c: C, month: string) {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { results: people } = await db.prepare(
    `SELECT e.id, e.full_name AS name, r.id AS repId, m.full_name AS manager
       FROM employees e JOIN reps r ON r.employee_id = e.id LEFT JOIN employees m ON m.id = e.manager_id
      WHERE e.company_id = ? AND e.status = 'active' AND ${employeeScope(c, "e")} ORDER BY e.full_name`,
  ).bind(co).all<{ id: string; name: string; repId: string; manager: string | null }>();
  const asked = c.req.query("employeeId");
  const wanted = asked === "me" ? (await myEmployee(c))?.id ?? "none" : asked;
  const chosen = wanted ? people.filter((p) => p.id === wanted) : people;
  // A rep's doctors are the areas they cover on the month's last day (or today, if sooner).
  const asOf = lastDay(month) < today() ? lastDay(month) : today();
  let bricks: string[] | null = c.get("scope").bricks;
  if (wanted) {
    const { results } = await db.prepare(
      `SELECT brick_id FROM rep_brick_assignments WHERE company_id = ?1 AND rep_id = ?2 AND valid_from <= ?3 AND (valid_to IS NULL OR valid_to >= ?3)`,
    ).bind(co, chosen[0]?.repId ?? "", asOf).all<{ brick_id: string }>();
    bricks = results.map((r) => r.brick_id);
  }
  return {
    asOf,
    people: people.map(({ id, name }) => ({ id, name })),
    chosen,
    emps: inList(chosen.map((p) => p.id)),
    doctorArea: bricks == null ? "1 = 1" : `d.brick_id IN (${inList(bricks)})`,
    from: `${month}-01`,
    to: lastDay(month),
  };
}

crmReports.get("/crm/reports/:kind", async (c) => {
  const kind = c.req.param("kind") as Kind;
  if (!KINDS.includes(kind)) return c.json({ error: "not_found" }, 404);
  const db = c.env.DB;
  const co = c.get("companyId");
  const month = isMonth(c.req.query("month")) ? c.req.query("month")! : monthOf(today());
  const f = await frame(c, month);
  const t = today();
  const done = `v.company_id = ?1 AND v.status = 'done' AND v.employee_id IN (${f.emps}) AND v.date BETWEEN ?2 AND ?3`;
  const all = async <T>(sql: string, ...more: (string | number)[]) => (await db.prepare(sql).bind(co, f.from, f.to, ...more).all<T>()).results;
  const head = { kind, month, today: t, people: f.people };

  switch (kind) {
    // The month at a glance. Same rules as "frequency": visits by the chosen people to the doctors in their areas.
    case "overview": {
      const s = await crmSettings(db, co);
      type D = { id: string; name: string; specialty: string; potential: string; loyalty: string; brickId: string; area: string | null; lastVisit: string | null };
      type V = { doctorId: string | null; date: string; planned: number; outcome: string | null; noted: number };
      const [docs, visits, cover, products] = await Promise.all([
        all<D>(
          `SELECT d.id, d.name, d.specialty, d.potential, d.loyalty, d.brick_id AS brickId, b.code AS area, x.last AS lastVisit
             FROM doctors d LEFT JOIN bricks b ON b.id = d.brick_id
             LEFT JOIN (SELECT doctor_id, MAX(date) AS last FROM visits WHERE company_id = ?1 AND status = 'done' AND doctor_id IS NOT NULL AND date <= ?3 GROUP BY doctor_id) x ON x.doctor_id = d.id
            WHERE d.company_id = ?1 AND d.status = 'approved' AND ${f.doctorArea} AND ?2 <> '' ORDER BY d.name`,
        ),
        all<V>(`SELECT v.doctor_id AS doctorId, v.date, v.plan_item_id IS NOT NULL AS planned, v.outcome, COALESCE(v.feedback, '') <> '' AS noted FROM visits v WHERE ${done} ORDER BY v.date, v.created_at`),
        db.prepare(
          `SELECT r.employee_id AS employeeId, a.brick_id AS brickId FROM rep_brick_assignments a JOIN reps r ON r.id = a.rep_id
            WHERE a.company_id = ?1 AND r.employee_id IN (${f.emps}) AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2)`,
        ).bind(co, f.asOf).all<{ employeeId: string; brickId: string }>().then((r) => r.results),
        all<{ label: string; value: number; doctors: number }>(
          `SELECT p.name AS label, COUNT(*) AS value, COUNT(DISTINCT v.doctor_id) AS doctors
             FROM visit_products vp JOIN visits v ON v.id = vp.visit_id JOIN products p ON p.id = vp.product_id
            WHERE ${done} GROUP BY vp.product_id ORDER BY value DESC, label`,
        ),
      ]);
      const need = new Map(docs.map((d) => [d.id, required(s, d.potential, d.loyalty)]));
      const made = new Map<string, number>();
      // A visit counts towards the requirement until its doctor has all the visits their class needs.
      const countedOn = new Map<string, number>();
      let counted = 0;
      let listed = 0;
      for (const x of visits) {
        if (!x.doctorId || !need.has(x.doctorId)) continue;
        const k = (made.get(x.doctorId) ?? 0) + 1;
        made.set(x.doctorId, k);
        listed++;
        if (k > need.get(x.doctorId)!) continue;
        counted++;
        countedOn.set(x.date, (countedOn.get(x.date) ?? 0) + 1);
      }
      const rows = docs.map((d) => ({ ...d, required: need.get(d.id)!, visits: made.get(d.id) ?? 0 }));
      const group = (id: string, label: string, list: typeof rows) => ({
        id, label, doctors: list.length,
        full: list.filter((d) => d.visits > 0 && d.visits >= d.required).length,
        part: list.filter((d) => d.visits > 0 && d.visits < d.required).length,
        none: list.filter((d) => !d.visits).length,
        required: list.reduce((a, d) => a + d.required, 0),
        counted: list.reduce((a, d) => a + Math.min(d.visits, d.required), 0),
      });
      const by = (key: (d: (typeof rows)[number]) => string) =>
        [...new Set(rows.map(key))].map((k) => group(k, k, rows.filter((d) => key(d) === k))).sort((a, b) => b.doctors - a.doctors);
      const byRep = f.chosen.map((p) => {
        const bricks = new Set(cover.filter((x) => x.employeeId === p.id).map((x) => x.brickId));
        return group(p.id, p.name, rows.filter((d) => bricks.has(d.brickId)));
      }).filter((g) => g.doctors > 0);
      // Progress over the working days. Visits on a day off show on the next working day, or on the last one so far.
      const days = workingDays(f.from, f.to, await settingsOn(db, co, f.from));
      const elapsed = days.filter((d) => d <= t).length;
      const upTo = (d: string) => [...countedOn].reduce((a, [on, k]) => a + (on <= d ? k : 0), 0);
      const pace = days.map((date, i) => ({ date, counted: date > t ? null : upTo(i === elapsed - 1 ? (t < f.to ? t : f.to) : date) }));
      const classes = new Map<string, number>();
      for (const d of docs) classes.set(`${d.potential}:${d.loyalty}`, (classes.get(`${d.potential}:${d.loyalty}`) ?? 0) + 1);
      const [top, size] = [...classes].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
      return c.json({
        ...head,
        totals: {
          doctors: rows.length, required: rows.reduce((a, d) => a + d.required, 0), counted, extra: listed - counted,
          seen: rows.filter((d) => d.visits).length, notSeen: rows.filter((d) => !d.visits).length, never: rows.filter((d) => !d.lastVisit).length,
          inPlan: visits.filter((x) => x.planned).length, outPlan: visits.filter((x) => !x.planned).length, pharmacies: visits.filter((x) => !x.doctorId).length,
        },
        calls: visits.filter((x) => x.doctorId).reduce((a, x) => {
          a.visits++;
          if (x.noted) a.noted++;
          if (x.outcome) a.outcomes[x.outcome] = (a.outcomes[x.outcome] ?? 0) + 1;
          return a;
        }, { visits: 0, noted: 0, outcomes: {} as Record<string, number> }),
        pace: { days: pace, elapsed, left: days.filter((d) => d >= t).length, workers: byRep.length },
        byRep, byArea: by((d) => d.area ?? "—"), bySpecialty: by((d) => d.specialty), products,
        sameClass: docs.length >= 20 && size / docs.length >= 0.9 ? { potential: top.split(":")[0], loyalty: top.split(":")[1], share: Math.round((100 * size) / docs.length) } : null,
        docs: rows.map(({ brickId: _, ...d }) => d),
      });
    }

    case "daily": {
      const rows = await all(
        `SELECT v.date AS id, v.date, SUM(v.doctor_id IS NOT NULL) AS doctors, SUM(v.customer_id IS NOT NULL) AS pharmacies, COUNT(*) AS total,
                COUNT(DISTINCT v.doctor_id) AS distinctDoctors, SUM(v.plan_item_id IS NULL) AS unplanned, COUNT(DISTINCT v.employee_id) AS reps
           FROM visits v WHERE ${done} GROUP BY v.date ORDER BY v.date`,
      );
      return c.json({ ...head, rows });
    }

    case "frequency": {
      const s = await crmSettings(db, co);
      const rows = await all<{ id: string; potential: string; loyalty: string; visits: number }>(
        `SELECT d.id, d.name, d.specialty, d.potential, d.loyalty, b.code AS brick,
                (SELECT COUNT(*) FROM visits v WHERE ${done} AND v.doctor_id = d.id) AS visits,
                (SELECT MAX(v.date) FROM visits v WHERE v.company_id = ?1 AND v.status = 'done' AND v.doctor_id = d.id AND v.date <= ?3) AS lastVisit
           FROM doctors d LEFT JOIN bricks b ON b.id = d.brick_id
          WHERE d.company_id = ?1 AND d.status = 'approved' AND ${f.doctorArea} ORDER BY d.potential, d.name`,
      );
      return c.json({
        ...head,
        rows: rows.map((r) => {
          const need = required(s, r.potential, r.loyalty);
          return { ...r, required: need, gap: r.visits - need, state: r.visits < need ? "under" : r.visits > need ? "over" : "ok" };
        }),
      });
    }

    case "plan": {
      const rows = await all<{ id: string; planned: number; onDay: number; otherDay: number; missed: number; upcoming: number; unplanned: number }>(
        `SELECT e.id, e.full_name AS name, m.full_name AS manager,
                (SELECT COUNT(*) FROM plan_weeks w WHERE w.company_id = ?1 AND w.employee_id = e.id AND w.week BETWEEN date(?5 || '-01', '-6 days') AND date(?5 || '-01', '+1 month', '-1 day')) AS planWeeks,
                (SELECT COUNT(*) FROM plan_weeks w WHERE w.company_id = ?1 AND w.employee_id = e.id AND w.status = 'approved' AND w.week BETWEEN date(?5 || '-01', '-6 days') AND date(?5 || '-01', '+1 month', '-1 day')) AS approvedWeeks,
                COUNT(i.id) AS planned,
                SUM(x.date = COALESCE(i.planned_date, i.date)) AS onDay,
                SUM(x.date IS NOT NULL AND x.date <> COALESCE(i.planned_date, i.date)) AS otherDay,
                SUM(i.id IS NOT NULL AND x.date IS NULL AND i.date < ?4) AS missed,
                SUM(i.id IS NOT NULL AND x.date IS NULL AND i.date >= ?4) AS upcoming,
                (SELECT COUNT(*) FROM visits v WHERE ${done} AND v.employee_id = e.id AND v.plan_item_id IS NULL) AS unplanned
           FROM employees e LEFT JOIN employees m ON m.id = e.manager_id
           LEFT JOIN visit_plans p ON p.company_id = e.company_id AND p.employee_id = e.id AND p.month = ?5
           LEFT JOIN plan_items i ON i.plan_id = p.id
           LEFT JOIN (SELECT v.plan_item_id, MIN(v.date) AS date FROM visits v WHERE v.company_id = ?1 AND v.status = 'done' AND v.plan_item_id IS NOT NULL GROUP BY v.plan_item_id) x
                  ON x.plan_item_id = i.id
          WHERE e.company_id = ?1 AND e.id IN (${f.emps}) GROUP BY e.id ORDER BY m.full_name, e.full_name`,
        t, month,
      );
      return c.json({
        ...head,
        rows: rows.map((r) => ({ ...r, achieved: r.planned ? Math.round(((r.onDay + r.otherDay) / r.planned) * 100) : null })),
      });
    }

    case "notSeen": {
      const days = Math.min(365, Math.max(1, Number(c.req.query("days")) || 30));
      const rows = await all<{ lastVisit: string | null }>(
        `SELECT d.id, d.name, d.specialty, d.potential, d.loyalty, b.code AS brick,
                (SELECT MAX(v.date) FROM visits v WHERE v.company_id = ?1 AND v.status = 'done' AND v.doctor_id = d.id AND v.date <= ?4) AS lastVisit
           FROM doctors d LEFT JOIN bricks b ON b.id = d.brick_id
          WHERE d.company_id = ?1 AND d.status = 'approved' AND ${f.doctorArea} AND ?2 <> '' AND ?3 <> ''`,
        t,
      );
      const since = (d: string) => Math.round((Date.parse(t) - Date.parse(d)) / 86400000);
      return c.json({
        ...head,
        days,
        rows: rows
          .map((r) => ({ ...r, daysSince: r.lastVisit ? since(r.lastVisit) : null }))
          .filter((r) => r.daysSince == null || r.daysSince >= days)
          .sort((a, b) => (b.daysSince ?? 1e9) - (a.daysSince ?? 1e9)),
      });
    }

    case "coverage": {
      const s = await crmSettings(db, co);
      const docs = await all<{ id: string; specialty: string; potential: string; loyalty: string; visits: number }>(
        `SELECT d.id, d.specialty, d.potential, d.loyalty, (SELECT COUNT(*) FROM visits v WHERE ${done} AND v.doctor_id = d.id) AS visits
           FROM doctors d WHERE d.company_id = ?1 AND d.status = 'approved' AND ${f.doctorArea}`,
      );
      type G = { id: string; label: string; doctors: number; visited: number; onTarget: number; required: number; visits: number; target?: boolean };
      const group = (key: (d: (typeof docs)[number]) => string) => {
        const m = new Map<string, G>();
        for (const d of docs) {
          const k = key(d);
          const g = m.get(k) ?? { id: k, label: k, doctors: 0, visited: 0, onTarget: 0, required: 0, visits: 0 };
          const need = required(s, d.potential, d.loyalty);
          g.doctors++;
          if (d.visits) g.visited++;
          if (d.visits >= need) g.onTarget++;
          g.required += need;
          g.visits += Math.min(d.visits, need);
          m.set(k, g);
        }
        return [...m.values()];
      };
      const order = (k: string) => "ABC".indexOf(k[0]) * 3 + ["writer", "trial", "non"].indexOf(k.split(":")[1] ?? "");
      const byClass = group((d) => `${d.potential}:${d.loyalty}`).sort((a, b) => order(a.id) - order(b.id));
      const bySpecialty = group((d) => d.specialty)
        .map((g) => ({ ...g, target: s.specialties.includes(g.id) }))
        .sort((a, b) => Number(b.target) - Number(a.target) || b.doctors - a.doctors);
      return c.json({ ...head, byClass, bySpecialty });
    }

    case "products": {
      const rows = await all<{ productId: string; product: string; specialty: string | null; main: number; other: number; doctors: number; pharmacies: number }>(
        `SELECT vp.product_id AS productId, p.name AS product, d.specialty,
                SUM(vp.position = 1) AS main, SUM(vp.position > 1) AS other,
                COUNT(DISTINCT v.doctor_id) AS doctors, SUM(v.customer_id IS NOT NULL) AS pharmacies
           FROM visit_products vp JOIN visits v ON v.id = vp.visit_id JOIN products p ON p.id = vp.product_id
           LEFT JOIN doctors d ON d.id = v.doctor_id
          WHERE ${done} GROUP BY vp.product_id, d.specialty`,
      );
      const m = new Map<string, { id: string; product: string; main: number; other: number; total: number; doctors: number; pharmacies: number; specialties: { name: string; n: number }[] }>();
      for (const r of rows) {
        const g = m.get(r.productId) ?? { id: r.productId, product: r.product, main: 0, other: 0, total: 0, doctors: 0, pharmacies: 0, specialties: [] };
        g.main += r.main;
        g.other += r.other;
        g.total += r.main + r.other;
        g.doctors += r.doctors;
        g.pharmacies += r.pharmacies;
        if (r.specialty) g.specialties.push({ name: r.specialty, n: r.main + r.other });
        m.set(r.productId, g);
      }
      const out = [...m.values()].map((g) => ({ ...g, specialties: g.specialties.sort((a, b) => b.n - a.n).slice(0, 3) }));
      return c.json({ ...head, rows: out.sort((a, b) => b.total - a.total) });
    }

    case "samples": {
      const rows = await all(
        `SELECT vs.product_id || ':' || v.employee_id AS id, p.name AS product, e.full_name AS employee,
                SUM(vs.qty) AS qty, COUNT(DISTINCT v.id) AS visits, COUNT(DISTINCT v.doctor_id) AS doctors
           FROM visit_samples vs JOIN visits v ON v.id = vs.visit_id JOIN products p ON p.id = vs.product_id JOIN employees e ON e.id = v.employee_id
          WHERE ${done} GROUP BY vs.product_id, v.employee_id ORDER BY p.name, e.full_name`,
      );
      const byDoctor = await all(
        `SELECT v.doctor_id || ':' || vs.product_id AS id, d.name AS doctor, d.specialty, p.name AS product, SUM(vs.qty) AS qty
           FROM visit_samples vs JOIN visits v ON v.id = vs.visit_id JOIN products p ON p.id = vs.product_id JOIN doctors d ON d.id = v.doctor_id
          WHERE ${done} GROUP BY v.doctor_id, vs.product_id ORDER BY qty DESC LIMIT 200`,
      );
      return c.json({ ...head, rows, byDoctor });
    }

    case "loyalty": {
      const rows = await all<{ fromP: string | null; fromL: string | null; potential: string; loyalty: string }>(
        `SELECT l.id, l.date, d.id AS doctorId, d.name, d.specialty, b.code AS brick, l.potential, l.loyalty, u.full_name AS changedBy,
                (SELECT o.potential FROM doctor_class_log o WHERE o.company_id = ?1 AND o.doctor_id = l.doctor_id AND (o.date < l.date OR (o.date = l.date AND o.rowid < l.rowid)) ORDER BY o.date DESC, o.rowid DESC LIMIT 1) AS fromP,
                (SELECT o.loyalty FROM doctor_class_log o WHERE o.company_id = ?1 AND o.doctor_id = l.doctor_id AND (o.date < l.date OR (o.date = l.date AND o.rowid < l.rowid)) ORDER BY o.date DESC, o.rowid DESC LIMIT 1) AS fromL
           FROM doctor_class_log l JOIN doctors d ON d.id = l.doctor_id LEFT JOIN bricks b ON b.id = d.brick_id LEFT JOIN users u ON u.id = l.changed_by
          WHERE l.company_id = ?1 AND l.date BETWEEN ?2 AND ?3 AND ${f.doctorArea} ORDER BY l.date DESC`,
      );
      const LOY = ["non", "trial", "writer"];
      const POT = ["C", "B", "A"];
      const moved = rows
        .filter((r) => r.fromP && (r.fromP !== r.potential || r.fromL !== r.loyalty))
        .map((r) => {
          const up = LOY.indexOf(r.loyalty) - LOY.indexOf(r.fromL!) || POT.indexOf(r.potential) - POT.indexOf(r.fromP!);
          return { ...r, direction: up > 0 ? "up" : up < 0 ? "down" : "same" };
        });
      return c.json({ ...head, rows: moved });
    }

    case "quality": {
      const rows = await all(
        `SELECT e.id, e.full_name AS name, m.full_name AS manager, COUNT(v.id) AS visits,
                SUM(v.loc_status = 'ok' OR v.loc_status = 'first') AS located, SUM(v.loc_status = 'far') AS far, SUM(v.loc_status = 'none') AS noLocation,
                SUM(v.late) AS late, SUM(COALESCE(v.feedback, '') <> '') AS noted, SUM(v.double_status = 'confirmed') AS doubles, ROUND(AVG(v.coach_rating), 1) AS rating
           FROM employees e LEFT JOIN employees m ON m.id = e.manager_id
           LEFT JOIN visits v ON v.employee_id = e.id AND ${done}
          WHERE e.company_id = ?1 AND e.id IN (${f.emps}) GROUP BY e.id ORDER BY m.full_name, e.full_name`,
      );
      return c.json({ ...head, rows });
    }

    case "coaching": {
      // Double visits with the chosen reps: one row per manager, day and rep, confirmed or still waiting.
      const rows = await all(
        `SELECT v.date, m.id AS managerId, m.full_name AS manager, e.full_name AS rep, COUNT(*) AS visits,
                SUM(v.double_status = 'confirmed') AS confirmed, SUM(v.double_status = 'pending') AS pending,
                ROUND(AVG(v.coach_rating), 1) AS rating
           FROM visits v JOIN employees e ON e.id = v.employee_id JOIN employees m ON m.id = v.double_employee_id
          WHERE ${done} AND v.double_status IN ('confirmed','pending')
          GROUP BY v.date, m.id, e.id ORDER BY v.date DESC, m.full_name, e.full_name`,
      );
      return c.json({ ...head, rows });
    }
  }
});
