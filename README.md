# Core Insights ERP

A cloud ERP for pharma and nutraceutical brand owners in Egypt. It replaces the
`Core_Insights_ERP.xlsx` workbook and covers sales, collections, batch and expiry
inventory, medical reps by brick, AR, P&L and ETA e-invoicing.

**Stack:** Cloudflare Workers + [Hono](https://hono.dev) (API) and Cloudflare D1 (SQLite database).

## Run locally

```powershell
npm install
npm run db:migrate:local
npm run dev
```

Then open http://localhost:8787/api/health.

## First deploy to Cloudflare

1. `npx wrangler login`
2. `npx wrangler d1 create core_insights`, then paste the printed `database_id` into `wrangler.jsonc`.
3. `npm run db:migrate:remote`
4. `npm run deploy`

After that, connect this GitHub repo in **Cloudflare dashboard → Workers & Pages → core-insights →
Settings → Builds → Connect**, so every push to `main` deploys automatically.

## Auth API

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/api/auth/signup` | `login` (email or phone), `password` (10+ chars), `fullName`, `companyNameAr`, `companyNameEn` | Creates the user, a company with default settings, and makes the user its owner; signs in |
| POST | `/api/auth/login` | `login`, `password` | Signs in (sets the `ci_session` cookie) |
| POST | `/api/auth/logout` | `{}` | Signs out |
| GET | `/api/auth/me` | | The user and their companies with roles |

- Passwords: PBKDF2-SHA256, 100,000 iterations, random salt.
- Sessions: random token in an HttpOnly, SameSite=Lax cookie (Secure over HTTPS); only its SHA-256 hash is stored; 30 days.
- 10 failed logins within 15 minutes lock that login for 15 minutes.
- Every POST/PUT/PATCH/DELETE must be `application/json` (CSRF guard).
- Company routes live under `/api/c/:companyId/…` and require a session plus an active membership.

### Invitations and members (owner only)

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/api/c/:companyId/invitations` | `login`, `role`, `repId` (required for `rep`) | Invite link valid 7 days, e.g. `https://…/invite#<token>` |
| GET | `/api/c/:companyId/invitations` | | Open invitations |
| DELETE | `/api/c/:companyId/invitations/:id` | `{}` | Revokes an open invitation |
| GET | `/api/c/:companyId/members` | | Members with roles and status |
| PATCH | `/api/c/:companyId/members/:userId` | any of `role`, `repId`, `active` | Changes role or deactivates; the last active owner is protected |
| GET | `/api/auth/invite/:token` | | Company, role, and whether the person already has an account |
| POST | `/api/auth/accept-invite` | `token`, plus `fullName` and `password` for new people | Joins the company; existing users must be signed in as the invited account |

Roles: `owner`, `accountant`, `sales_manager`, `rep`, `warehouse`, `viewer`. A `rep` login is tied to one rep
record and sees only customers in the bricks that rep covers today. Invite links are not emailed yet: the owner
copies the link and shares it (for example on WhatsApp).

Tests: start `npx wrangler dev --port 8799`, then run `.\scripts\test-auth.ps1`, `.\scripts\test-members.ps1`
and `.\scripts\test-rep-invite.local.ps1` (local only). The first two also take `-Base <live URL>`.

## Database design rules

- Every business table has `company_id`, and child rows reference parents by `(company_id, id)`.
  A row can never point at another company's data. Every query must also filter by `company_id`.
- Money is stored as integer piastres (1 EGP = 100); percentages as basis points (30% = 3000).
- Stock on hand is always the sum of `stock_movements`; it is never typed in.
- The rep and unit cost on an invoice are frozen when it is posted, so moving a brick to another
  rep or changing a cost never rewrites history.
- Posted documents are voided with a reason, never deleted.

Schema: [migrations/0001_init.sql](migrations/0001_init.sql).

## Web screens

React + Vite app in `web/`, built to `web/dist` and served by the same Worker
(`assets` in wrangler.jsonc; `/api/*` always reaches the Worker first).

| Command | What it does |
|---|---|
| `npm run dev` | Worker + API + built screens on http://127.0.0.1:8799 (run `npm run build` first) |
| `npm run dev:web` | Vite with hot reload on :5173, proxying `/api` to :8799 |
| `npm run deploy` | build the screens, then `wrangler deploy` |

Screens: sign-in, invitation, company picker, dashboard, customers + customer
statement, receivables aging, invoices + printable invoice, receipts, inventory,
team (owner only). Arabic (RTL) by default with an English switch. Reps see only
their bricks and never see cost, profit or stock value. Entering invoices and
receipts on screen is the next release.

Read APIs (all under `/api/c/:companyId`): `GET /dashboard?from&to`, `/ar?asOf&all=1`,
`/inventory`, `/customers?q`, `/customers/:id?from&to`, `/invoices?from&to&q`,
`/invoices/:id`, `/receipts?from&to&q`, `/reps`, `/company`.

## Data entry

| Endpoint (under `/api/c/:companyId`) | Who | What |
|---|---|---|
| `GET /entry/products` | members | products with sellable batches (in stock, unexpired), FEFO order |
| `GET /entry/customers/:id` | members (reps: own bricks) | balance, credit limit, current rep, open invoices |
| `POST /invoices[?dryRun=1]` | owner, accountant, sales manager | post a sales invoice; dry run returns the preview |
| `POST /invoices/:id/void` | owner, accountant | void with a reason; returns stock; refused if paid or returned against |
| `POST /receipts` | owner, accountant, sales manager, rep (own customers) | record a receipt; settles the oldest open invoices |
| `POST /receipts/:id/void` | owner, accountant | void with a reason |

Posting rules: FEFO batch split (another batch needs a reason); expired stock
is never sold; rep, brick and unit cost are frozen on the invoice; over the
credit limit is refused unless an owner or sales manager gives a reason (audited);
a trigger keeps stock from going below zero even when two people sell at once.
Errors come back as `{ error: "invalid", problems: [{ code, line?, … }] }`.

## Running without Excel

Everything the workbook did now has a screen. The Excel import is only for
bringing over history once; after that, data is entered in the app.

| Area | Screen | API (under `/api/c/:companyId`) | Who can change it |
|---|---|---|---|
| Company details, VAT, credit and expiry rules, opening cash | Settings | `GET/PATCH /settings` | owner |
| Cash categories | Settings | `GET/POST/PATCH /cash-categories` | owner, accountant |
| Customers (code `c…` is automatic) | Customers → New / Edit | `POST/PATCH /customers` | owner, accountant, sales manager |
| Products | Products | `GET/POST/PATCH /products` | owner, accountant |
| Regions, territories, bricks, reps, rep ↔ brick from a date | Sales map | `/geo`, `/regions`, `/territories`, `/bricks`, `/bricks/:id/assign`, `/reps` | owner, sales manager |
| Stock in (new batches, optional supplier bill) | Stock in | `GET/POST /goods-receipts`, `/:id/void` | owner, accountant, warehouse |
| Expired / damaged / samples / counts | Adjustments | `GET/POST /adjustments`, `/:id/void` | owner, accountant, warehouse |
| Returns (credit notes, with or without an invoice) | Returns | `GET/POST /credit-notes`, `/invoices/:id/returnable` | owner, accountant, sales manager |
| Expenses and other income | Cash book | `GET/POST /cash-entries`, `/:id/void` | owner, accountant |
| Cheques: deposited → cleared or bounced | Cheques | `GET /cheques`, `POST /receipts/:id/cheque` | owner, accountant |
| Suppliers, bills, payments | Suppliers | `/suppliers`, `/supplier-bills`, `/supplier-payments` | owner, accountant |
| Profit and loss, cash position | Profit & loss, Cash book | `GET /pnl`, `GET /cash-position` | read: owner, accountant, sales manager, viewer |

Reassigning a brick closes the old rep's assignment the day before, so past
sales stay with the rep who made them. A bounced cheque drops out of the
customer's paid amount. Reps never see cost, profit, suppliers or stock-in value.
Document numbers: invoices continue the Excel numbering; others use
`CN-`, `R-`, `GR-`, `ADJ-`, `SB-`, `SP-`.

### Delete all company data

Settings → Danger zone (owner only). `GET /reset` shows what would go;
`POST /reset {confirm}` needs the company name (Arabic or English) typed exactly.
Deletes every transaction, customer, product, batch, supplier, rep and the sales
map in one transaction. Keeps the company details and rules, cash categories,
the team and their logins (and the reps linked to a login or invitation), and
the audit log, which records who ran it. Numbering restarts from 1.
Cloudflare D1 Time Travel can still restore the database to a point in the last
30 days (`wrangler d1 time-travel restore`) if it was run by mistake.

## Income & expenses

The menu's "Income & expenses" page (`/pnl`) has two tabs:

- **Income & expenses**: money in (customer collections, other income and
  funding by category) and money out (expense categories, supplier payments),
  month by month, with the running balance. Date filter with presets; click a
  month to see its lines. API: `GET /cashflow?from&to`. Same rules as the cash
  position: from `cash_start_date`, cheques count once cleared.
- **Profit & loss**: unchanged.

`scripts/finance-sheet-sql.cjs` imported the old "Total Balance Sheet" workbook
(expenses by column, month blocks) into the cash book once. Customer collections
in that sheet were copies of ERP receipts and were skipped. Each row carries the
reference `sheet:<row>:<column>`, so re-running adds nothing.

## People, org chart and branding (shared platform, phase 1)

- **Employees** (`/employees`) is the one list of people every module reads. A rep is the sales side of an employee: creating a rep creates its employee (or links an existing one), and name and hire date stay in step. Migration 0008 turned every existing rep into an employee (`e-<rep id>`) and linked rep logins.
- **Org chart** (`/org-chart`) is drawn from each employee's manager. Loops are refused. When someone leaves, their reports and pending approvals move to their manager, their rep record is deactivated and their login (unless owner) is switched off.
- **Approvals** (`approval_requests`, `src/lib/approvals.ts`): a module opens a request with `openApproval`; it goes to the first active manager above the requester, or to the owner. `GET /approvals?box=inbox|sent`, `POST /approvals/:id/decide`. What happens on a decision is registered per kind in `HANDLERS` (filled by Horizon NAS).
- **Branding** (Settings → Branding, owner only): app name, main colour, logo, and the domains that belong to the company. `GET /api/brand` returns the brand for the domain the browser is on, so the sign-in page shows it. Routing a custom domain to the Worker is still set up on Cloudflare.
