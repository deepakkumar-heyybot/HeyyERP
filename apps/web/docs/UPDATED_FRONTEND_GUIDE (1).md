# heyyERP Employee Frontend — Updated Frontend Guide

This guide covers the final frontend package `heyyerp-frontend-final` for V-Rub Suspensions. It describes only what is in the delivered code. Features that need backend work are listed in `BACKEND_DEPENDENCIES_FOR_DEEPAK.md`.

## 1. Folder structure

```
heyyerp-frontend-final/
├── index.html                 Vite entry page
├── package.json / package-lock.json
├── tsconfig.json, vite.config.ts
├── public/                    Static assets (favicon)
├── deploy/nginx.conf.example  Example static-host config with SPA fallback (placeholders only)
├── docs/                      Guides, reports, audit and plans
└── src/
    ├── main.tsx               Start-up: checks API/Auth configuration, creates router and query cache
    ├── App.tsx                Route tree (public auth pages + protected app behind AccessGate)
    ├── api/                   openapi.json, generated schema.d.ts, typed client, config, auditedOperations.ts
    ├── auth/                  Better Auth client and sign-in / sign-up / reset / 2FA / invitation pages
    ├── app/                   Shell, session + plant scope, navigation, route access rules, AccessGate
    ├── kit/                   Schema-driven list / detail / form toolkit and untyped HTTP helper
    ├── components/            Shared UI, dashboard widgets (KPIs, charts, flow strip, work queues)
    ├── lib/                   Formatting, dashboard data helpers, work-queue definitions
    ├── modules/               Business modules (procurement, inventory, manufacturing, quality, sales,
    │                          finance/GST, people/maintenance/kaizen, masters, engineering, approvals,
    │                          admin, admin-access, admin-team, inter-unit)
    ├── pages/                 Dashboard (Home), Notifications, status pages
    ├── styles.css             Design tokens and component styles
    └── test/                  34 test files (Vitest + Testing Library, mocked API only)
```

## 2. Installation and local run

Requires Node.js 20.19 or later (Vite 7) and npm.

```bash
npm ci                 # install exact locked dependencies
npm run dev            # http://localhost:5173
```

In development the app talks to `http://localhost:8000` (ERP API) and `http://localhost:3001` (sign-in service) unless you set the variables below. Both services must be running and must allow the frontend origin with credentials (CORS).

Other commands:

| Command | What it does |
|---|---|
| `npm test` | All automated tests (mocked; no server contacted) |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Type check + production build into `dist/` |
| `npm run api:types` | Regenerate `schema.d.ts` from `src/api/openapi.json` (only after a reviewed contract update) |

## 3. Environment variables (placeholders only)

Create a local file such as `.env.local` (never commit it) or set the variables in your CI/hosting build step:

```
VITE_API_URL=https://erp-api.example.com
VITE_AUTH_URL=https://erp-auth.example.com
```

| Variable | Purpose | Notes |
|---|---|---|
| `VITE_API_URL` | Public origin of the ERP API | Bare origin. The code adds `/api/v1`. **Required for production builds.** |
| `VITE_AUTH_URL` | Public origin of the sign-in (Better Auth) service | Bare origin. The code adds `/api/auth`. **Required for production builds.** |

These are build-time values baked into the bundle; they are public URLs, not secrets. If a production build is made without them, the app shows a configuration error page instead of silently calling localhost.

## 4. Authentication flow

1. **Sign in** (`/sign-in`): email + password with show/hide control, loading and error states, rate-limit message, safe return to the page you asked for (`?next=`).
2. **Two-step sign-in** (`/two-factor`, `/setup-2fa`): TOTP or backup code when the account requires it.
3. **Sign up** (`/sign-up`): for invited people; creates the sign-in account and sends verification.
4. **Forgot / reset password** (`/forgot-password`, `/reset-password`).
5. **Accept invitation** (`/accept-invitation/:id`): joins the organisation after sign-in or sign-up.
6. **Access check**: every protected page sits behind `AccessGate`, which calls `GET /api/v1/me`. `401` → back to sign-in (with return path); `403` → "No access"; network/server error → retry screen. Changing user or access clears cached data so one person never sees another's records.
7. **Sign out**: from the top bar; clears cached and draft data.

Identity, role, modules, permissions and plant scope always come from `/me`. The frontend hides what you cannot use, but the API remains the authority.

## 5. Roles, access and navigation

- Sidebar sections: Dashboard and self-service; Master data; Operations (Procurement, Inventory, Manufacturing, Quality, Sales & dispatch, **Inter-unit**); Back office (Finance, GST & TDS, Maintenance, HR, Kaizen, Reports); Administration.
- Each entry appears only with the needed module/permission. Typing a URL is checked by the same rules before the page loads its data; denied pages show a clear access message.
- Operators land on Production routes and have no Approvals; QA lands on the Quality queue when granted.
- Mobile: the sidebar becomes a drawer opened from the menu button.

## 6. Main routes and modules

| Route | Module / page |
|---|---|
| `/` | Role-aware dashboard |
| `/approvals` | Inbox, all-pending (with `approval.view_all`), detail, delegations |
| `/procurement` | Indents, RFQs and comparison, purchase orders, late deliveries |
| `/inventory` | Stock, lots, GRNs, issues, transfers, counts, reservations, reports |
| `/manufacturing` | Route board, work orders, lots, batches, compounds, machines, moulds, shift entries, reports |
| `/quality` | QA queue, inspections, holds, NCRs, plans, instruments |
| `/sales` | Orders, quotes, prices, dispatches, invoices (IRN/EWB), challans, schedule imports, scrap sales, inter-unit invoices |
| `/inter-unit` | **New hub:** transfers between plants, transfers waiting for an inter-unit invoice, recent inter-unit invoices |
| `/finance`, `/gst` | Bills, payments, receipts, receivables, journals, accounts, periods, assets, depreciation, TDS, statements, GST returns |
| `/maintenance`, `/hr`, `/kaizen`, `/my` | PM, breakdowns, moulds, reliability; employees, attendance, leave, appraisals, calendar; kaizen; self-service |
| `/masters`, `/engineering` | Plants, departments, stores, customers, vendors, reference data; items, BOMs, routes |
| `/reports` | Report library and exports |
| `/admin` | **Organisation**, Users (incl. **Invite by email**, **Reset password**), Roles, Approval rules, Company settings, Audit log, Background jobs |

## 7. Dashboard

One layout for all roles; widgets appear according to grants:

- **Command-center band** with role, plant scope and date.
- **Plant flow · order to cash**: Indent → PO → Goods receipt → Stores → Production → Quality → Dispatch → Invoice → Receipt, with live counts and links.
- **KPI tiles**: approvals waiting, QA queue, late supplier deliveries, items below reorder point (executives) or role-specific metrics.
- **Work waiting in your areas**: permission-derived record counts (e.g. "purchase orders open for goods receipt"), with plant-scope labels, retry on failure.
- **Recent activity** (administrators): the latest audit-log entries.
- **My Work Today** (approval items), **Quick actions**, **Performance & Progress** charts, **Department overview**, **Alerts & exceptions**.

Every number comes from an API list or summary. No targets, forecasts, OEE, sales-vs-plan or sample figures are shown.

## 8. Users, team and organisation (Administration)

Requires the `admin` permission (MD and Plant Head see Company settings read-only).

- **Organisation tab**: organisation name and identifier from the sign-in service; member and pending-invitation counts; ERP access totals by status; plants with GSTIN/state code; members table showing who already has ERP access and who is **waiting for access**, with a Give access link; pending invitations.
- **Users tab**: list filterable by status and role, with role, plant access and status; **Give access** (person already signed up) and **Invite by email** (new person).
- **Invite by email**: email, optional name, role (with its permission preview), plant access (all or selected, at least one). Sends `POST /admin/users/invite`. The message says the server *accepted* the invitation; e-mail delivery is the sign-in service's job and is not claimed.
- **User detail**: change role, plants or status; **Reset password** (confirmation, then `POST /admin/users/{id}/reset-password`); **Deactivate access**; recent audit activity.
- **Roles tab**: role access matrix (roles × modules), compare two roles, per-role permission grid with plain-language descriptions. Read-only: permissions belong to roles; there is no per-person override in the API.

## 9. Building and deploying

```bash
npm ci
VITE_API_URL=https://<approved-api-origin> VITE_AUTH_URL=https://<approved-auth-origin> npm run build
```

Upload the contents of `dist/` to any static host (nginx, Netlify, Vercel, Azure Static Web Apps, S3 + CloudFront). Requirements:

1. **SPA fallback**: every unknown path must return `index.html` (see `deploy/nginx.conf.example`; on Netlify use a `/* /index.html 200` rewrite; on Vercel a rewrite to `/index.html`).
2. **HTTPS** on the frontend, API and sign-in origins (cookies are sent with credentials).
3. **CORS** on the API and sign-in service must allow the frontend origin with `Access-Control-Allow-Credentials: true`; the sign-in service must list the frontend origin as trusted, and cookie domain/SameSite settings must allow cross-site use if the origins differ.
4. Cache `/assets/*` long-term; serve `index.html` with `no-cache`.

Nothing has been deployed by this work. Deepak must supply the approved public API and sign-in URLs, CORS/trusted-origin changes and hosting access.
