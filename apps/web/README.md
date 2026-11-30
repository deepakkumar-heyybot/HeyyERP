# heyyERP web (fresh frontend)

React + TypeScript frontend for the heyyERP backend (V-Rub Suspensions).

## Stack

- Vite, React 19, TypeScript (strict), React Router 7
- TanStack Query for server data (caching, refetch, retries only on network/server errors)
- `openapi-fetch` with types generated from the backend's OpenAPI spec: every API call is type-checked
  against the real endpoints, parameters and response fields
- Better Auth client for sign-in, sign-up, password reset, invitations and TOTP two-step sign-in
- Plain CSS with design tokens (`src/styles.css`), icons from `lucide-react`

## Run it

Needs Node 20+ and the backend running (API on :8000, auth service on :3001; see the backend's
`docs/FRONTEND_LOCAL_SETUP.md`).

```bash
npm install
cp .env.example .env        # VITE_API_URL, VITE_AUTH_URL
npm run dev                 # http://localhost:5173
```

Other scripts: `npm run build`, `npm run typecheck`, `npm test`.

`VITE_API_URL` and `VITE_AUTH_URL` are bare origins (`https://erp-api.example.com`, no `/api/v1`).
A trailing slash or an accidental `/api/v1` / `/api/auth` is removed. In development they default to
`localhost:8000` and `localhost:3001`; a **production build with either one missing shows a
"not configured" screen** instead of silently calling localhost. Both services must allow the app's
exact origin with credentials (cookies).

### When the backend changes

Export the spec and regenerate the types; TypeScript then points at every screen affected:

```bash
curl http://localhost:8000/api/v1/openapi.json -o src/api/openapi.json
npm run api:types
npm run typecheck
npm test        # the contract test flags any screen whose method or path no longer exists
```

## Layout

| Path | What |
|---|---|
| `src/api/client.ts` | typed API client, `unwrap()` (data or `ApiError` with the backend's `detail` and request id), file downloads |
| `src/api/schema.d.ts` | generated from `openapi.json` — do not edit |
| `src/auth/` | Better Auth client and the sign-in, sign-up, reset, verify, two-step and invitation pages |
| `src/app/AccessGate.tsx` | asks `GET /me` before any signed-in page: sign-in, 2FA setup, "waiting for access" or the app |
| `src/app/session.tsx` | who is signed in, `can(permission)`, `hasModule(module)`, plant selection |
| `src/app/nav.ts` | the menu; each entry names the module a role needs |
| `src/app/AppShell.tsx` | sidebar, top bar (plant switcher, notifications, sign out), mobile drawer |
| `src/components/ui.tsx` | status badges, page header, cards, tabs, error alert with request id, empty/loading, fields, pager, dialog, toasts |
| `src/lib/format.ts` | money (₹ with Indian grouping), quantities, dates — strings only, no floating point |
| `src/lib/useListParams.ts` | list filters and paging kept in the URL |
| `src/pages/` | screens |

## Rules the screens follow (from the backend hand-over)

1. The backend enforces every rule; hiding a button is convenience, never security.
2. Show the backend's `detail` text; never replace it with a generic message.
3. Money and quantities are strings; no floating-point arithmetic.
4. Nothing is deleted: show status (cancelled, inactive, reversed).
5. 404 can mean "outside your plant".
6. Take statuses from the response; don't recompute them.
7. Send only the fields an endpoint lists.

## What's built

Every module in the backend has screens. 423 endpoints are reachable from the UI.

| Area | Screens |
|---|---|
| Sign-in | sign in, sign up, invitations, email verification, password reset, two-step (TOTP) setup and challenge, "waiting for access" |
| Dashboard | role-aware view (approvals, QA queue, late deliveries, reorder, WIP, expiring lots), quick actions |
| Approvals | inbox (mine / all, by state), detail with route and decision, delegation, public approve-by-link page `/approve/:token` |
| Master data | plants (address, print profile), departments, stores, customers (address, credit, statement), vendors (approval, bank account, deactivate), payment terms, tax codes, categories, units |
| Engineering | items (plant policies, specs, customer part numbers, BOM in force, where-used, changes, standard cost), BOMs (lines, submit, revise), routes (stages, revise, retire) |
| Procurement | indents, RFQs (invite, quotes, comparison, award), purchase orders (submit, receive goods, close, cancel, receiving, history), late deliveries |
| Inventory | stock and lots (trace, quarantine, hold, NCR), GRNs (QA release, supplier bill), issues (with lot preview), transfers, counts, reservations, valuation, expiring, reorder, reconciliation |
| Manufacturing | stage board (move, QA gate, pack), work orders, production lots (trace, rework, return, cost), compound batches (weigh, mix, QA), compounds, machines, moulds, shift entries, OEE, WIP |
| Quality | QA queue, inspections, holds, NCRs with 8D steps and disposition, inspection plans, instruments and calibration |
| Sales | orders (schedule, dispatch), quotations, price list, dispatches (packing list, trace, invoice), invoices (PDF, e-invoice/IRN, e-way bill), challans, schedule imports, scrap sales, inter-unit invoices |
| Finance & GST | supplier bills (3-way match, book, TDS), payment proposals and runs, payments, receipts and allocation, ageing, collections, journals, chart of accounts, periods, fixed assets and depreciation, TDS, trial balance, consolidation, GST returns, GSTR-2B check |
| Maintenance | PM plans, breakdowns (spares, close), mould life, MTTR/MTBF |
| HR | my leave (everyone), employees, leave requests and calendar, attendance, appraisals, holidays and shifts, leave types |
| Kaizen | ideas, evaluation, implementation, savings, rewards, attachments |
| Reports | catalogue from the backend, filters, CSV / Excel / PDF |
| Admin | users, roles, approval rules, company settings (with history), audit log, background jobs, GST portal jobs |

### How the screens are made

The common screens (lists, detail pages, forms and action dialogs) come from a small engine in
`src/kit/`. It reads the backend's own API definition (`src/api/openapi.json`) at runtime: field names,
types, required fields, choices and limits all come from the API. Fields that hold an id become pickers
(`src/kit/lookups.ts` says which list each comes from). Module files in `src/modules/` say which
columns, filters and actions each screen has, and when each action applies. Approvals, the stage board,
reports, company settings, batch weighing and the dashboard are written by hand.

When the backend changes, refresh `src/api/openapi.json` and run `npm run api:types`. The forms pick up
the change by themselves, and the type check points at any hand-written screen that needs attention.

## Testing

`tools/` holds what was used to test this against a real local backend: `reset.sh` (fresh database,
roles, two plants, one user per role, departments and demo data created through the API by each role),
`flows.mjs` / `flows2_body.mjs` (23 end-to-end flows in a real browser, each as the role that does it:
approve, receive, QA release, stage moves, pack, dispatch, invoice + PDF, bills, receipts, batches, issues,
transfers, counts, holds and NCRs, quotes and orders, employees and leave, kaizen, settings, reports,
delegation) and `crawl.mjs` (opens every screen and the first record of every list and reports errors).
Last run: all 23 flows pass; 144 screens open with no errors. The scripts use local paths and dev
passwords; adjust them before using them elsewhere.

`npm test` runs everything that needs no server (274 tests, about 20 seconds):

- `src/test/p0-*.test.tsx`, `p1-*.test.ts(x)`: the compatibility checklist cases (FE-P0-*, FE-P1-*),
  with a fetch mock that records method, path, query, headers and body. Fixtures are shaped like the
  OpenAPI responses and use synthetic ids.
- `src/test/contract.test.ts`: every method and path the screens name exists in `src/api/openapi.json`.
- `src/test/smoke.test.tsx`: every in-app screen of the page inventory mounts against empty,
  contract-shaped answers without crashing.

`tools/reset.sh` drops a database. It now refuses to run unless
`HEYYERP_ALLOW_LOCAL_RESET=yes-drop-my-local-db` is set and the database is on localhost.

See `docs/compatibility-report.md` for the checklist status, item by item.

## Known limits

- Non-admin users can't pick a colleague by name when delegating approvals, and HR can't pick a sign-in
  when linking an employee. The backend has no user list for non-admins; the picker says so. A small
  backend endpoint (people directory) would fix this.
- Purchase order lines take one due date or a schedule of up to 24 dates, on creation and while the
  order is a draft. An approved order stays read-only (the API has no amendment endpoint).
- Rarer screens use the generated forms: complete and validated by the backend, but plainer than the
  hand-made ones.

## November 2026 final package

- `docs/UPDATED_FRONTEND_GUIDE.md` — structure, setup, environment variables, auth flow, routes, build and deployment.
- `docs/FRONTEND_COMPLETION_REPORT.md` — what was reviewed, built and fixed, test/type/build results, limitations.
- `docs/BACKEND_DEPENDENCIES_FOR_DEEPAK.md` — features blocked on backend APIs or decisions, and open questions.
- `deploy/nginx.conf.example` — static hosting with SPA fallback (placeholders only).
