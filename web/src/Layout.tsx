import { useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Loading } from "./components/ui";
import { roleKey, useI18n, type Key } from "./i18n";
import { AutoSync } from "./components/sync";
import { useApi, useSession, type Company } from "./session";
import { PrintFrame, type PrintAssets } from "./print";
import { canQuit, quitApp } from "./appHistory";
import { relink } from "./push";

const STAFF = ["owner", "accountant", "sales_manager", "warehouse", "viewer"];
const FIN = ["owner", "accountant", "sales_manager", "viewer"];

type NavItem = { to: string; key: Key; icon: string; roles?: string[] };
type NavGroup = { group?: Key; items: NavItem[] };
export type AppId = "erp" | "hr" | "crm" | "settings";
export type AppDef = { id: AppId; key: Key; sub: Key; icon: string; roles?: string[]; groups: NavGroup[] };

/** A medical rep sees only visits, HR requests and read-only numbers for their area. */
export const REP_PAGES = new Set(["home", "my-numbers", "crm-today", "crm-plan", "doctors", "crm-activities", "crm-reports", "targets", "my-requests", "approvals", "account", "my-stock", "notifications"]);

const ICON = {
  home: "M3 11l9-8 9 8M5 9v12h14V9M10 21v-6h4v6",
  approvals: "M20 6L9 17l-5-5",
  apps: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
};

/** The platform's apps. Each has its own menu; approvals are shared by all of them. */
export const APPS: AppDef[] = [
  {
    id: "erp", key: "appErp", sub: "appErpSub", icon: "M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8",
    groups: [
      { items: [
        { to: "dashboard", key: "dashboard", icon: "M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z" },
        { to: "my-numbers", key: "myNumbers", icon: "M4 20V10m6 10V4m6 16v-7m6 7V8", roles: ["rep"] },
        { to: "my-stock", key: "myStock", icon: "M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8", roles: ["rep"] },
      ] },
      { group: "navSales", items: [
        { to: "customers", key: "customers", icon: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0" },
        { to: "invoices", key: "invoices", icon: "M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8" },
        { to: "sample-invoices", key: "sampleInvoices", icon: "M6 2h9l5 5v15H6zM14 2v6h6M10 13l2 2 4-4", roles: STAFF },
        { to: "receipts", key: "receipts", icon: "M3 6h18v12H3zM3 10h18M7 15h4" },
        { to: "cheques", key: "cheques", icon: "M3 7h18v10H3zM6 13h6M15 13h3", roles: FIN },
        { to: "delivery-notes", key: "deliveryNotes", icon: "M3 7h11v10H3zM14 10h4l3 3v4h-7M7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", roles: STAFF },
        { to: "returns", key: "returns", icon: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" },
        { to: "ar", key: "ar", icon: "M4 20V10m6 10V4m6 16v-7m6 7V8" },
        { to: "sales-map", key: "salesMap", icon: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14m6-12v14", roles: STAFF },
      ] },
      { group: "navStock", items: [
        { to: "inventory", key: "inventory", icon: "M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" },
        { to: "products", key: "products", icon: "M4 7h16M4 12h16M4 17h10" },
        { to: "stock-in", key: "stockIn", icon: "M12 3v12m-5-5l5 5 5-5M4 21h16", roles: STAFF },
        { to: "stock-transfers", key: "transfers", icon: "M4 8h13l-3-3M20 16H7l3 3", roles: STAFF },
        { to: "adjustments", key: "adjustments", icon: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4", roles: STAFF },
      ] },
      { group: "navMoney", items: [
        { to: "cash-book", key: "cashBook", icon: "M2 7h20v12H2zM16 13h2M2 11h20", roles: FIN },
        { to: "pnl", key: "incomeExpenses", icon: "M3 3v18h18M7 15l4-4 3 3 6-7", roles: FIN },
        { to: "suppliers", key: "suppliers", icon: "M3 21V8l6-4v17M9 21h12V10l-6-3", roles: FIN },
      ] },
    ],
  },
  {
    id: "hr", key: "appNas", sub: "appNasSub", icon: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0",
    groups: [
      { items: [
        { to: "my-requests", key: "myRequests", icon: "M9 5h6M9 3h6v4H9zM5 5h2v16h10V5h2M9 12h6M9 16h4" },
        { to: "hr-desk", key: "hrDesk", icon: "M3 7h18v13H3zM8 7V4h8v3M3 13h18", roles: ["owner", "accountant"] },
        { to: "payroll", key: "payroll", icon: "M2 6h20v12H2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 12h0M18 12h0", roles: ["owner", "accountant"] },
      ] },
      { group: "navPeople", items: [
        { to: "employees", key: "employees", icon: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0M19 8v6M22 11h-6", roles: STAFF },
        { to: "org-chart", key: "orgChart", icon: "M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4M6 16v-4h12v4", roles: STAFF },
      ] },
    ],
  },
  {
    id: "crm", key: "appCrm", sub: "appCrmSub", icon: "M4 4v6a6 6 0 0 0 12 0V4M10 16v2a4 4 0 0 0 8 0v-3M18 15a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    groups: [
      { items: [
        { to: "crm-today", key: "crmToday", icon: "M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" },
        { to: "crm-plan", key: "crmPlan", icon: "M4 5h16v16H4zM4 10h16M9 3v4M15 3v4" },
        { to: "doctors", key: "doctors", icon: "M4 4v6a6 6 0 0 0 12 0V4M10 16v2a4 4 0 0 0 8 0v-3M18 15a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" },
        { to: "crm-activities", key: "activities", icon: "M20 12V8H4v4M2 12h20v8H2zM12 8v12M12 8c-2-4-6-4-6-1s6 1 6 1zm0 0c2-4 6-4 6-1s-6 1-6 1z" },
        { to: "targets", key: "targets", icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h0" },
        { to: "crm-reports", key: "crmReports", icon: "M4 20V10M10 20V4M16 20v-7M22 20H2" },
        { to: "team-plans", key: "teamPlans", icon: "M4 5h16v16H4zM4 10h16M9 3v4M15 3v4M8 14h3M8 17h6", roles: ["owner", "sales_manager", "accountant", "viewer"] },
        { to: "crm-team", key: "crmTeam", icon: "M3 3v18h18M7 15l4-4 3 3 6-7", roles: ["owner", "sales_manager", "accountant", "viewer"] },
      ] },
    ],
  },
  {
    id: "settings", key: "settings", sub: "settingsSub", roles: ["owner", "accountant"],
    icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4",
    groups: [
      { items: [
        { to: "settings", key: "settings", icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" },
        { to: "import", key: "importCenter", icon: "M12 15V3m-5 5l5-5 5 5M4 15v6h16v-6", roles: ["owner"] },
      ] },
    ],
  },
];

/**
 * Pages that share one menu line and show as tabs at the top of each other. Every page keeps its own address,
 * so links in old notifications still open; each tab still follows its page's roles.
 */
const HUBS: { key: Key; tabs: { to: string; key: Key }[] }[] = [
  { key: "invoices", tabs: [{ to: "invoices", key: "invoices" }, { to: "sample-invoices", key: "sampleInvoices" }, { to: "delivery-notes", key: "deliveryNotes" }] },
  { key: "receipts", tabs: [{ to: "receipts", key: "receipts" }, { to: "cheques", key: "cheques" }] },
  { key: "stockMoves", tabs: [{ to: "stock-in", key: "stockIn" }, { to: "stock-transfers", key: "hubTransfers" }, { to: "adjustments", key: "hubAdjustments" }] },
  { key: "accountsHub", tabs: [{ to: "cash-book", key: "cashBook" }, { to: "pnl", key: "incomeExpenses" }, { to: "pnl?tab=pnl", key: "pnl" }] },
  { key: "employees", tabs: [{ to: "employees", key: "employees" }, { to: "org-chart", key: "orgChart" }] },
  { key: "team", tabs: [{ to: "team-plans", key: "teamPlans" }, { to: "crm-team", key: "crmTeam" }] },
];
const pageOf = (to: string) => to.split("?")[0];
const hubOf = (page: string) => HUBS.find((h) => h.tabs.some((x) => pageOf(x.to) === page));

/** The menu lines: pages of one hub fold into its first page this member can open. */
function menuLines(groups: NavGroup[]) {
  const open = new Set(groups.flatMap((g) => g.items.map((i) => i.to)));
  const done = new Set<unknown>();
  return groups.map((g) => ({
    ...g,
    items: g.items.flatMap((i) => {
      const hub = hubOf(i.to);
      if (!hub) return [{ ...i, pages: [i.to] }];
      if (done.has(hub)) return [];
      done.add(hub);
      const pages = [...new Set(hub.tabs.map((x) => pageOf(x.to)))].filter((p) => open.has(p));
      return [{ ...i, key: pages.length > 1 ? hub.key : i.key, pages }];
    }),
  })).filter((g) => g.items.length);
}

function HubTabs({ page, groups, onClickCapture }: { page: string; groups: NavGroup[]; onClickCapture: (e: MouseEvent<HTMLElement>) => void }) {
  const { t } = useI18n();
  const { pathname, search } = useLocation();
  const hub = hubOf(page);
  if (!hub || pathname.split("/").filter(Boolean).length !== 3) return null; // only on the lists, not on one document
  const open = new Set(groups.flatMap((g) => g.items.map((i) => i.to)));
  const tabs = hub.tabs.filter((x) => open.has(pageOf(x.to)));
  if (tabs.length < 2) return null;
  const inner = new URLSearchParams(search).get("tab");
  const here = tabs.find((x) => x.to === `${page}?tab=${inner}`) ?? tabs.find((x) => x.to === page);
  return (
    <nav className="hub-tabs" aria-label={t(hub.key)} onClickCapture={onClickCapture}>
      {tabs.map((x) => <Link key={x.to} to={x.to} className={x === here ? "active" : ""} aria-current={x === here ? "page" : undefined}>{t(x.key)}</Link>)}
    </nav>
  );
}

/** Which app a page belongs to (approvals and home belong to none). */
const PAGE_APP = new Map<string, AppId>();
for (const a of APPS) for (const g of a.groups) for (const i of g.items) PAGE_APP.set(i.to, a.id);
PAGE_APP.set("team", "settings");
PAGE_APP.set("crm-settings", "settings");
PAGE_APP.set("receipts", "erp");
PAGE_APP.set("payroll", "hr");
export const appOfPage = (page: string) => PAGE_APP.get(page) ?? null;

/** Pages a rep who leads others on a dotted line (acting supervisor) also gets. */
export const DOTTED_PAGES = ["crm-team", "team-plans"];

/** Pages about the member's own work; a login that is nobody on the staff list does not get them. */
export const PERSONAL_PAGES = ["crm-today", "crm-plan", "my-requests"];

/**
 * The menu of an app as this member sees it. `dotted`: a rep login that leads a dotted-line team.
 * `linked`: the login is someone on the staff list (false hides the personal pages).
 */
export function visibleGroups(app: AppDef, role: string, limited: boolean, dotted = false, linked = true) {
  const extra = (to: string) => dotted && role === "rep" && DOTTED_PAGES.includes(to);
  return app.groups
    .map((g) => ({ ...g, items: g.items.filter((n) => (linked || !PERSONAL_PAGES.includes(n.to)) && (extra(n.to) || ((!n.roles || n.roles.includes(role)) && !(n.roles === FIN && limited) && (role !== "rep" || REP_PAGES.has(n.to))))) }))
    .filter((g) => g.items.length);
}
/** The apps this member can open, each with the page it opens on (managers open Visits on the reports overview). */
export function visibleApps(role: string, limited: boolean, dotted = false, linked = true) {
  return APPS.filter((a) => !a.roles || a.roles.includes(role))
    .map((a) => {
      const items = visibleGroups(a, role, limited, dotted, linked).flatMap((g) => g.items);
      const team = role !== "rep" ? items.find((i) => i.to === "crm-reports") : undefined;
      return { app: a, first: (team ?? items[0])?.to };
    })
    .filter((x): x is { app: AppDef; first: string } => !!x.first);
}

/** The phone bar along the bottom: reps get their day, those who run the business get its daily pages. */
const BOTTOM_ROLES = ["owner", "sales_manager", "accountant"];
const MANAGER_NAV: { to: string; key: Key; icon: string }[] = [
  { to: "home", key: "home", icon: ICON.home },
  { to: "invoices", key: "invoices", icon: "M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8" },
  { to: "receipts", key: "receipts", icon: "M3 6h18v12H3zM3 10h18M7 15h4" },
  { to: "approvals", key: "approvalsPage", icon: ICON.approvals },
];
const REP_NAV: { to: string; key: Key; icon: string }[] = [
  { to: "home", key: "navToday", icon: ICON.home },
  { to: "crm-plan", key: "navPlan", icon: "M4 5h16v16H4zM4 10h16M9 3v4M15 3v4" },
  { to: "doctors", key: "doctors", icon: "M4 4v6a6 6 0 0 0 12 0V4M10 16v2a4 4 0 0 0 8 0v-3M18 15a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" },
  { to: "my-requests", key: "myRequests", icon: "M9 5h6M9 3h6v4H9zM5 5h2v16h10V5h2M9 12h6M9 16h4" },
];

export const useCompany = () => {
  const { companyId } = useParams();
  const { me } = useSession();
  return me?.companies.find((c) => c.id === companyId) as Company;
};

/** What the current member may do; mirrors the API role checks. */
export const useCan = () => {
  const role = useCompany()?.role ?? "";
  return {
    invoice: ["owner", "accountant", "sales_manager"].includes(role),
    receive: ["owner", "accountant", "sales_manager"].includes(role),
    void: ["owner", "accountant"].includes(role),
  };
};

export function Layout() {
  const { me, logout } = useSession();
  const { t, lang, setLang } = useI18n();
  const { companyId } = useParams();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const scope = useApi<{ limited: boolean; dottedTeam?: number; linked?: boolean }>(companyId ? `/c/${companyId}/my-scope` : null, true);
  // Stamp and letterhead for every printout; reloaded when they are changed in Settings.
  const printAssets = useApi<PrintAssets>(companyId ? `/c/${companyId}/print-assets` : null);
  useEffect(() => {
    const again = () => printAssets.reload();
    window.addEventListener("ci:print-assets", again);
    return () => window.removeEventListener("ci:print-assets", again);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  // Some browser extensions hang for minutes inside their own click listener on
  // links that stay on screen (the sidebar). Handle a plain left click here, in
  // the capture phase, so the click never reaches those listeners.
  // Ctrl/Shift/middle clicks still go through as normal links.
  const onNavClickCapture = (e: MouseEvent<HTMLElement>) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const href = a.getAttribute("href");
    if (!href?.startsWith("/")) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
    navigate(href);
  };

  // Phone menu: the page behind it doesn't scroll, and Escape closes it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.body.classList.add("menu-lock");
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.classList.remove("menu-lock");
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = me?.companies.find((c) => c.id === companyId);
  useEffect(() => {
    if (current) document.title = current.brandName || t("appName");
  }, [current?.brandName, t]);

  if (me === undefined) return <Loading />;
  if (me === null) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />;
  const company = me.companies.find((c) => c.id === companyId);
  if (!company) return <Navigate to="/" replace />;
  // A rep who opens another page by its address goes back home.
  const page = loc.pathname.split("/")[3] ?? "home";
  const dotted = (scope.data?.dottedTeam ?? 0) > 0;
  const linked = scope.data?.linked !== false;
  // (A dotted-line lead's team page waits for the scope to load before deciding.)
  if (company.role === "rep" && !REP_PAGES.has(page) && !(DOTTED_PAGES.includes(page) && (scope.data == null || dotted)))
    return <Navigate to={`/c/${company.id}/home`} replace />;
  const name = lang === "ar" ? company.nameAr : company.nameEn;
  const limited = !!scope.data?.limited;
  const appId = appOfPage(page);
  const app = appId ? APPS.find((a) => a.id === appId) ?? null : null;
  const groups = app ? visibleGroups(app, company.role, limited, dotted, linked) : [];
  const bottom = company.role === "rep" ? REP_NAV : BOTTOM_ROLES.includes(company.role) ? MANAGER_NAV : null;
  const inHub = (to: string) => page === to || (!!hubOf(to) && hubOf(to) === hubOf(page));
  const appName = company.brandName || t("appName");
  // White label: the company colour replaces the default theme colour.
  const theme = company.brandColor
    ? ({
        "--brand": company.brandColor,
        "--brand-2": company.brandColor,
        "--brand-soft": `color-mix(in srgb, ${company.brandColor} 12%, white)`,
        "--side": `color-mix(in srgb, ${company.brandColor} 55%, black)`,
        "--side-active": company.brandColor,
      } as CSSProperties)
    : undefined;

  return (
    <div className={`shell ${open ? "nav-open" : ""} ${bottom ? "has-bottom-nav" : ""}`} style={theme}>
      <AutoSync />
      <aside className="side" onClick={() => setOpen(false)}>
        <div className="brand">
          {company.brandLogo ? <img className="logo" src={company.brandLogo} alt="" /> : <Logo />}
          <div>
            <div className="brand-name">{appName}</div>
            <div className="brand-co" title={name}>{name}</div>
          </div>
          <button className="menu-close" aria-label={t("close")}>✕</button>
        </div>
        <nav onClickCapture={onNavClickCapture}>
          {app ? (
            <>
              <div className="nav-group">
                <NavLink to="home" end><svg viewBox="0 0 24 24" aria-hidden><path d={ICON.apps} /></svg>{t("allApps")}</NavLink>
              </div>
              <div className="nav-app">{t(app.key)}</div>
              {menuLines(groups).map((g, i) => (
                <div key={i} className="nav-group">
                  {g.group && <div className="nav-head">{t(g.group)}</div>}
                  {g.items.map((n) => (
                    <NavLink key={n.to} to={n.to} className={n.pages.includes(page) ? "active" : undefined}>
                      <svg viewBox="0 0 24 24" aria-hidden><path d={n.icon} /></svg>
                      {t(n.key)}
                    </NavLink>
                  ))}
                </div>
              ))}
            </>
          ) : (
            <div className="nav-group">
              <NavLink to="home"><svg viewBox="0 0 24 24" aria-hidden><path d={ICON.home} /></svg>{t("home")}</NavLink>
              {visibleApps(company.role, limited, dotted, linked).map(({ app: a, first }) => (
                <NavLink key={a.id} to={first}><svg viewBox="0 0 24 24" aria-hidden><path d={a.icon} /></svg>{t(a.key)}</NavLink>
              ))}
            </div>
          )}
          <div className="nav-group">
            <NavLink to="approvals"><svg viewBox="0 0 24 24" aria-hidden><path d={ICON.approvals} /></svg>{t("approvalsPage")}</NavLink>
          </div>
        </nav>
        <div className="side-foot">
          <div className="who">
            <div className="who-name">{me.user.fullName}</div>
            <div className="who-role">{t(roleKey(company.role))}</div>
          </div>
          <Link to="account">{t("changePassword")}</Link>
          {me.companies.length > 1 && <Link to="/">{t("switchCompany")}</Link>}
          <button className="link" onClick={logout}>{t("signOut")}</button>
        </div>
      </aside>
      <div className="backdrop" onClick={() => setOpen(false)} aria-hidden />
      <div className="main">
        <div className="topbar">
          <button className="menu-btn" aria-label="menu" onClick={() => setOpen((o) => !o)}>☰</button>
          <Link to="home" className="apps-btn" aria-label={t("allApps")} title={t("allApps")}><svg viewBox="0 0 24 24" aria-hidden><path d={ICON.apps} /></svg></Link>
          <div className="topbar-co">{app ? <><b>{t(app.key)}</b><span className="topbar-co-name"> · {name}</span></> : name}</div>
          <Bell companyId={company.id} />
          <button className="lang" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>{t("language")}</button>
          <QuitButton />
        </div>
        <main className="content">
          <HubTabs page={page} groups={groups} onClickCapture={onNavClickCapture} />
          <PrintFrame assets={printAssets.data ?? null}>
            <ErrorBoundary key={loc.pathname} title={t("genericError")} reload={t("reloadPage")}>
              <Outlet />
            </ErrorBoundary>
          </PrintFrame>
        </main>
      </div>
      {bottom && (
        <nav className="bottom-nav" onClickCapture={onNavClickCapture}>
          {bottom.map((b) => (
            <NavLink key={b.to} to={b.to} end className={inHub(b.to) ? "active" : undefined}>
              <svg viewBox="0 0 24 24" aria-hidden><path d={b.icon} /></svg>
              <span>{t(b.key)}</span>
            </NavLink>
          ))}
          <button type="button" onClick={() => setOpen(true)}>
            <svg viewBox="0 0 24 24" aria-hidden><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            <span>{t("navMore")}</span>
          </button>
        </nav>
      )}
    </div>
  );
}

/** Unread notices. Checked on every page change, on coming back to the app, and when a push arrives. */
function Bell({ companyId }: { companyId: string }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const q = useApi<{ unread: number }>(`/c/${companyId}/notifications?count=1`);
  useEffect(() => { relink(companyId).catch(() => {}); }, [companyId]);
  useEffect(() => {
    q.reload();
    const again = () => { if (document.visibilityState === "visible") q.reload(); };
    const sw = navigator.serviceWorker as ServiceWorkerContainer | undefined;
    document.addEventListener("visibilitychange", again);
    window.addEventListener("ci:notices-read", again);
    sw?.addEventListener("message", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("ci:notices-read", again);
      sw?.removeEventListener("message", again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, pathname]);
  const n = q.data?.unread ?? 0;
  return (
    <Link to="notifications" className="apps-btn bell" aria-label={n ? `${t("notifications")} (${n})` : t("notifications")} title={t("notifications")}>
      <svg viewBox="0 0 24 24" aria-hidden><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9zM10 20a2.2 2.2 0 0 0 4 0" /></svg>
      {n > 0 && <span className="bell-n">{n > 99 ? "99+" : n}</span>}
    </Link>
  );
}

/** The Android app has no browser bar, so it gets a quit button: one tap asks, a second within 3 seconds closes. */
function QuitButton() {
  const { t } = useI18n();
  const [step, setStep] = useState<"idle" | "again" | "refused">("idle");
  useEffect(() => {
    if (step === "idle") return;
    const id = setTimeout(() => setStep("idle"), step === "again" ? 3000 : 6000);
    return () => clearTimeout(id);
  }, [step]);
  if (!canQuit) return null;
  return (
    <>
      <button className={`quit-btn ${step === "again" ? "armed" : ""}`} aria-label={t("quitApp")} title={t("quitApp")}
        onClick={() => { if (step === "again") quitApp().then(() => setStep("refused")); else setStep("again"); }}>
        <svg viewBox="0 0 24 24" aria-hidden><path d="M12 3v9M6.3 6.3a8 8 0 1 0 11.4 0" /></svg>
      </button>
      {step !== "idle" && <div className="toast" role="status">{t(step === "again" ? "quitAgain" : "quitRefused")}</div>}
    </>
  );
}

export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="8" />
      <path d="M9 22V12m7 10V8m7 14v-6" />
    </svg>
  );
}
