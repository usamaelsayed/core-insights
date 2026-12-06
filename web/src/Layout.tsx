import { useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Loading } from "./components/ui";
import { roleKey, useI18n, type Key } from "./i18n";
import { useApi, useSession, type Company } from "./session";

const STAFF = ["owner", "accountant", "sales_manager", "warehouse", "viewer"];
const FIN = ["owner", "accountant", "sales_manager", "viewer"];

type NavItem = { to: string; key: Key; icon: string; roles?: string[] };

/** A medical rep sees only visits, HR requests and read-only numbers for their area. */
export const REP_PAGES = new Set(["home", "my-numbers", "crm-today", "crm-plan", "doctors", "my-requests", "approvals"]);
const NAV: { group?: Key; items: NavItem[] }[] = [
  { items: [
    { to: "home", key: "home", icon: "M3 11l9-8 9 8M5 9v12h14V9M10 21v-6h4v6" },
    { to: "dashboard", key: "dashboard", icon: "M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z" },
    { to: "my-numbers", key: "myNumbers", icon: "M4 20V10m6 10V4m6 16v-7m6 7V8", roles: ["rep"] },
  ] },
  {
    group: "navSales",
    items: [
      { to: "customers", key: "customers", icon: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0" },
      { to: "invoices", key: "invoices", icon: "M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8" },
      { to: "receipts", key: "receipts", icon: "M3 6h18v12H3zM3 10h18M7 15h4" },
      { to: "returns", key: "returns", icon: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" },
      { to: "ar", key: "ar", icon: "M4 20V10m6 10V4m6 16v-7m6 7V8" },
    ],
  },
  {
    group: "navStock",
    items: [
      { to: "inventory", key: "inventory", icon: "M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" },
      { to: "products", key: "products", icon: "M4 7h16M4 12h16M4 17h10" },
      { to: "stock-in", key: "stockIn", icon: "M12 3v12m-5-5l5 5 5-5M4 21h16", roles: STAFF },
      { to: "adjustments", key: "adjustments", icon: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4", roles: STAFF },
    ],
  },
  {
    group: "navMoney",
    items: [
      { to: "cash-book", key: "cashBook", icon: "M2 7h20v12H2zM16 13h2M2 11h20", roles: FIN },
      { to: "cheques", key: "cheques", icon: "M3 7h18v10H3zM6 13h6M15 13h3", roles: FIN },
      { to: "suppliers", key: "suppliers", icon: "M3 21V8l6-4v17M9 21h12V10l-6-3", roles: FIN },
      { to: "pnl", key: "incomeExpenses", icon: "M3 3v18h18M7 15l4-4 3 3 6-7", roles: FIN },
    ],
  },
  {
    group: "navPeople",
    items: [
      { to: "employees", key: "employees", icon: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0M19 8v6M22 11h-6", roles: STAFF },
      { to: "org-chart", key: "orgChart", icon: "M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4M6 16v-4h12v4", roles: STAFF },
    ],
  },
  {
    group: "navNas",
    items: [
      { to: "my-requests", key: "myRequests", icon: "M9 5h6M9 3h6v4H9zM5 5h2v16h10V5h2M9 12h6M9 16h4" },
      { to: "approvals", key: "approvalsPage", icon: "M20 6L9 17l-5-5" },
      { to: "hr-desk", key: "hrDesk", icon: "M3 7h18v13H3zM8 7V4h8v3M3 13h18", roles: ["owner", "accountant"] },
      { to: "payroll", key: "payroll", icon: "M2 6h20v12H2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 12h0M18 12h0", roles: ["owner", "accountant"] },
    ],
  },
  {
    group: "navCrm",
    items: [
      { to: "crm-today", key: "crmToday", icon: "M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" },
      { to: "crm-plan", key: "crmPlan", icon: "M4 5h16v16H4zM4 10h16M9 3v4M15 3v4" },
      { to: "doctors", key: "doctors", icon: "M4 4v6a6 6 0 0 0 12 0V4M10 16v2a4 4 0 0 0 8 0v-3M18 15a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" },
      { to: "crm-team", key: "crmTeam", icon: "M3 3v18h18M7 15l4-4 3 3 6-7", roles: ["owner", "sales_manager", "accountant", "viewer"] },
      { to: "crm-settings", key: "crmSettings", icon: "M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4", roles: ["owner"] },
    ],
  },
  {
    group: "navSetup",
    items: [
      { to: "sales-map", key: "salesMap", icon: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14m6-12v14" },
      { to: "team", key: "team", icon: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm14 10v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8", roles: ["owner"] },
      { to: "settings", key: "settings", icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4", roles: STAFF },
    ],
  },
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
  const scope = useApi<{ limited: boolean }>(companyId ? `/c/${companyId}/my-scope` : null);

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
  if (company.role === "rep" && !REP_PAGES.has(page)) return <Navigate to={`/c/${company.id}/home`} replace />;
  const name = lang === "ar" ? company.nameAr : company.nameEn;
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
    <div className={`shell ${open ? "nav-open" : ""}`} style={theme}>
      <aside className="side" onClick={() => setOpen(false)}>
        <div className="brand">
          {company.brandLogo ? <img className="logo" src={company.brandLogo} alt="" /> : <Logo />}
          <div>
            <div className="brand-name">{appName}</div>
            <div className="brand-co" title={name}>{name}</div>
          </div>
        </div>
        <nav onClickCapture={onNavClickCapture}>
          {NAV.map((g, i) => {
            // A manager who sees only part of the company does not get company-wide money.
            const items = g.items.filter((n) => (!n.roles || n.roles.includes(company.role)) && !(n.roles === FIN && scope.data?.limited) && (company.role !== "rep" || REP_PAGES.has(n.to)));
            if (!items.length) return null;
            return (
              <div key={i} className="nav-group">
                {g.group && <div className="nav-head">{t(g.group)}</div>}
                {items.map((n) => (
                  <NavLink key={n.to} to={n.to}>
                    <svg viewBox="0 0 24 24" aria-hidden><path d={n.icon} /></svg>
                    {t(n.key)}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="side-foot">
          <div className="who">
            <div className="who-name">{me.user.fullName}</div>
            <div className="who-role">{t(roleKey(company.role))}</div>
          </div>
          {me.companies.length > 1 && <Link to="/">{t("switchCompany")}</Link>}
          <button className="link" onClick={logout}>{t("signOut")}</button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <button className="menu-btn" aria-label="menu" onClick={() => setOpen((o) => !o)}>☰</button>
          <div className="topbar-co">{name}</div>
          <button className="lang" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>{t("language")}</button>
        </div>
        <main className="content">
          <ErrorBoundary key={loc.pathname} title={t("genericError")} reload={t("reloadPage")}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>
    </div>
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
