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

Test: start `npx wrangler dev --port 8799`, then run `.\scripts\test-auth.ps1`.

## Database design rules

- Every business table has `company_id`, and child rows reference parents by `(company_id, id)`.
  A row can never point at another company's data. Every query must also filter by `company_id`.
- Money is stored as integer piastres (1 EGP = 100); percentages as basis points (30% = 3000).
- Stock on hand is always the sum of `stock_movements`; it is never typed in.
- The rep and unit cost on an invoice are frozen when it is posted, so moving a brick to another
  rep or changing a cost never rewrites history.
- Posted documents are voided with a reason, never deleted.

Schema: [migrations/0001_init.sql](migrations/0001_init.sql).
