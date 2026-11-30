# heyyERP Backend–Frontend Compatibility Audit

> **FINAL AUDIT COMPLETE — source and contract audit completed with the explicit verification limitations recorded below.** “Complete” means every requested audit section was addressed; it does not imply authenticated runtime tests or unperformed database checks passed.
>
> Scope is the updated frontend at `frontend_jay_/updated/heyyerp-web-back-clone-compat/heyyerp-web` against backend `back_clone`, branch `dev`. No application code, database, environment, or Git state has been changed. No tests or migrations were run.

## Progress checklist

| Audit area | Status | Evidence / limitation |
|---|---|---|
| Revisions, worktree and incoming Git history | Complete | Backend branch/HEAD and origin/dev match the recorded commit; 23 commit metadata/diff summaries are in Stage 17. Existing untracked/modified backend work is preserved. |
| Migration source and data risks | Complete — source only | Migrations 0038–0044 and notable backfills/security notes are summarized in Stage 3. Current live alembic_version was not re-queried; owner previously reported 0044, historical only. |
| Live OpenAPI versus frontend contract | Complete | Live GET showed 387 paths / 487 operations; FE snapshot 332 paths / 423 operations; all 423 FE pairs exist live and 64 additional live operations are mapped. |
| Endpoint-by-endpoint source and frontend mapping | Complete — source/contract | Stages 4–10 account for 487 operations (42+103+80+74+69+65+54); Stage 12 maps each method/path to a backend route handler and source authorization/scope markers. No business writes were made. |
| Shared schema drift | Complete — structural comparison | Stage 13 compared 451 shared schema names: 17 with top-level property/required-set differences, 80 live-only and 7 FE-only names. Nested constraints and actual business payloads are not runtime-verified. |
| Frontend routes and pages | Complete — source inventory | Stage 16 inventories 187 literal route declarations, 1 computed route, 14 index declarations and module families; page integration is tied to endpoint batches. No browser role session or responsive visual test was performed. |
| BRD roles, RBAC, tenant and plant | Complete — source comparison | 12 BRD roles compared with backend catalog and FE/mock access. Tenant and unit-scope design inspected; live user assignments/cross-tenant behavior remain unverified. |
| Workflow actions and state rules | Complete — source comparison | Generic and representative workflow actions plus approval eligibility/self-approval checks reviewed. Role-specific runtime 403/409 outcomes remain unverified; approval UI eligibility needs a backend response field. |
| Actual live API GET responses | Partial by access | Health/readiness and live OpenAPI were verified. Authenticated /me, plant list and module response bodies were not obtained through an authorized existing session. |
| Tests and browser responsiveness | Inspected, not run | 29 frontend test files and responsive source rules inventoried. Tests and visual browser checks were not run under the audit restrictions. |
| Mismatch register, roadmap and owner questions | Complete | Stage 18 contains the prioritized register, ADD/UPDATE/REMOVE roadmap and unresolved Deepak/product-owner questions. |
## Stage 0 — Verified baseline and safety

Backend path: `D:\heyybot\ERP\under_erp\back_clone`. The worktree has pre-existing changes: modified `apps/web/package-lock.json`; untracked `.local/`, `ERP shema.sql`, `env.env`, `env1.env`, `env2.env`, and `scripts/dev-start.ps1`. Their contents were not read where they could expose environment values; all are preserved. The frontend candidate is not being modified except for this requested report.

The running API was read with GET only. `GET /api/v1/openapi.json` returned OpenAPI 3.1.0, title `heyyERP API`, version `0.1.0`, 387 paths and 487 operations. Health/readiness previously returned success and database connected. Readiness does not establish the current migration revision. No POST/PUT/PATCH/DELETE requests were made.

### Evidence classes used

- **Source verified:** inspected backend/frontend source and migration files.
- **Contract verified:** compared the running API OpenAPI GET response with `src/api/openapi.json`.
- **Live response verified:** reserved for actual service GET responses. So far limited to health/readiness and OpenAPI metadata.
- **Not verified:** authenticated `/api/v1/me`, plants and business endpoint payloads. The browser-control connector failed to initialize and no safe existing-session access path was available. No stored credentials or cookies were accessed.

## Stage 1 — API contract comparison (draft findings)

The frontend contract contains 423 operations; all 423 method/path pairs exist in the live API OpenAPI. The running API adds 64 operations absent from the bundled frontend contract. Stages 4–10 now classify all 487 operations by page/caller and evidence; absence from the frontend contract alone is not treated as a missing feature.

The live OpenAPI does not declare an authentication security scheme or per-operation security requirements. Source code does enforce authentication and permissions; generated OpenAPI alone cannot tell the frontend the required role/permission. It lists response statuses 200, 201, 204 and 422, while runtime code also returns auth/authorization/conflict/not-found errors. That error/security documentation gap needs explicit tracking.

### New operations absent from the FE bundled contract

| Backend tag | Missing operations |
|---|---|
| Administration (14) | `GET /api/v1/admin/modules`; `GET /api/v1/admin/permissions`; `GET /api/v1/admin/portal-users`; `GET /api/v1/admin/roles/{role_id}`; `GET /api/v1/admin/terminals`; `PATCH /api/v1/admin/roles/{role_id}`; `POST /api/v1/admin/portal-users`; `POST /api/v1/admin/portal-users/{portal_user_id}/deactivate`; `POST /api/v1/admin/roles`; `POST /api/v1/admin/terminals`; `POST /api/v1/admin/terminals/{terminal_id}/disable`; `POST /api/v1/admin/users/{user_id}/reset-password`; `POST /api/v1/admin/users/invite`; `POST /api/v1/admin/users/shop-floor` |
| AI (2) | `POST /api/v1/ai/ask`; `POST /api/v1/ai/extract` |
| Approvals (1) | `POST /api/v1/approvals/bulk-approve` |
| Customer portal (5) | `GET /api/v1/portal/dispatches`; `GET /api/v1/portal/invoices`; `GET /api/v1/portal/invoices/{invoice_id}/pdf`; `GET /api/v1/portal/me`; `GET /api/v1/portal/schedules` |
| E-invoice / EWB (6) | `GET /api/v1/sales/inter-unit-invoices/{invoice_id}/einvoice`; `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb`; `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb/cancel`; `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb/vehicle`; `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/irn`; `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/irn/cancel` |
| Finance (2) | `GET /api/v1/finance/export/vouchers`; `POST /api/v1/finance/assets/{asset_id}/sale-approval` |
| HR (1) | `POST /api/v1/hr/attendance/punch-log` |
| Inventory (6) | `GET /api/v1/inventory/ageing`; `GET /api/v1/inventory/purchase-returns`; `GET /api/v1/inventory/purchase-returns/{return_id}`; `POST /api/v1/inventory/counts/{count_id}/scan`; `POST /api/v1/inventory/purchase-returns/{return_id}/apply`; `POST /api/v1/inventory/purchase-returns/{return_id}/debit-note` |
| Labels (2) | `GET /api/v1/inventory/scan`; `GET /api/v1/labels/{kind}/{subject_id}` |
| Manufacturing (3) | `GET /api/v1/manufacturing/mrp`; `POST /api/v1/manufacturing/mrp/indents`; `POST /api/v1/manufacturing/shift-entries/voice` |
| Procurement (6) | `GET /api/v1/procurement/cash-purchases`; `GET /api/v1/procurement/cash-purchases/{purchase_id}`; `GET /api/v1/procurement/late-supplies`; `GET /api/v1/procurement/vendor-ratings`; `POST /api/v1/procurement/cash-purchases`; `POST /api/v1/procurement/cash-purchases/{purchase_id}/cancel` |
| Quality (11) | `GET /api/v1/quality/ppap`; `GET /api/v1/quality/ppap/{ppap_id}`; `GET /api/v1/quality/spc/characteristics`; `GET /api/v1/quality/spc/characteristics/{characteristic_id}/chart`; `POST /api/v1/quality/ppap`; `POST /api/v1/quality/ppap/{ppap_id}/decision`; `POST /api/v1/quality/ppap/{ppap_id}/elements/{element_no}`; `POST /api/v1/quality/ppap/{ppap_id}/submit`; `POST /api/v1/quality/spc/characteristics`; `POST /api/v1/quality/spc/characteristics/{characteristic_id}/readings`; `POST /api/v1/quality/spc/readings/{subgroup_id}/exclude` |
| Sales mailbox (5) | `DELETE /api/v1/sales/mailbox/senders`; `GET /api/v1/sales/mailbox/messages`; `GET /api/v1/sales/mailbox/senders`; `POST /api/v1/sales/mailbox/check`; `PUT /api/v1/sales/mailbox/senders` |

### Shared schema changes already confirmed

OpenAPI root request/response comparison found new fields in 22 shared operations:

- Compounds: `t90_min`, `t90_max`, `sg_min`, `sg_max` on create, detail, update.
- Compound batches: `t90_minutes`, `specific_gravity` on create/detail/start-mixing/mixed/QA; QA request also accepts them.
- Machines: `ideal_cycle_seconds` on create/detail/update.
- Moulds: `cycle_seconds`, `cavities` on create/detail/update.
- Inter-unit invoices: request adds `tax_code_id`, `item_tax_codes`; response adds `irn_status`, `lines` on create/detail/cancel/GST-reference. Nested line fields require further audit.
- Fixed assets: response adds `proposed_sale_value`, `sale_approval_id`, `sale_approval_status` on create/update/detail/dispose.
- Attachments: `GET /api/v1/attachments` `entity_type` enum adds `ppap_element`; frontend enum remains `kaizen`, `breakdown`.

The frontend uses generated types from `src/api/schema.d.ts` and generic form metadata from `src/api/openapi.json` (`src/kit/spec.ts`). Fields absent from the bundled contract are unavailable to contract-derived forms and typed responses. Stage 13 maps the structural deltas; caller behavior is classified in Stages 4–10.

## Stage 2 — Source-verified high-priority findings

### Approval decision controls

The frontend renders Approve/Reject whenever a visible approval is pending (`src/modules/approvals.tsx:219-230`). The API intentionally lets the submitter view their own approval (`apps/api/src/heyyerp_api/workflow/engine.py:391-403`) but denies that submitter a decision (`:273-274`). It also enforces current-step owner, delegation, plant scope and override at decision time (`:269-291`). The page tells users the server checks eligibility (`src/modules/approvals.tsx:221-222`), so this is not evidence of a backend authorization bypass; it is a misleading action-visibility gap. A reliable UI gate likely needs an API-provided `can_decide`/reason because delegation and override eligibility are server-side. **Priority: High; frontend issue with a backend response-contract dependency.**

### Role catalog management

`src/modules/admin.tsx:189-217` lists, searches and compares roles but has no role create/edit controls. User access forms already fetch `GET /api/v1/admin/roles` (`:50`), while the live API adds role/module/permission catalog and role CRUD endpoints. The frontend can assign an existing role but cannot manage custom role definitions. **Priority: High; frontend-only integration against existing endpoints.**

### Approval All scope

Frontend gates the All tab and query using `approval.view_all` (`src/modules/approvals.tsx:37-53,62-65`). Backend enforces `approval.view_all` or the stronger `approval.override` and applies the viewer’s plant scope (`apps/api/src/heyyerp_api/workflow/engine.py:373-380`). The frontend intentionally uses the narrower approved permission rule; live account behavior is not verified.

### Tenant and plant scope

Backend maps a trusted organization slug to a tenant (`apps/api/src/heyyerp_api/security.py:118-123`), authenticates an active ERP profile (`:192-218`), places trusted tenant context on protected requests (`:221-238`), and opens tenant-scoped DB sessions (`apps/api/src/heyyerp_api/db.py:44-70`). Unit scope is loaded from `erp.user_unit_scope` (`security.py:153-168`); `None` means all plants (`:42,64-66`), and an empty result is converted to `None` (`:167`). Thus no scope rows mean “all plants” in this implementation, not zero plants. Confirm with Deepak that this is the intended assignment convention and how true zero-access accounts are represented. Frontend labels and filters use `/me` plus active-unit GETs (`src/app/session.tsx:15-21,70-75`), but actual authenticated responses were not inspected.

### Route access

The frontend derives menu visibility from module/permission grants (`src/app/nav.ts:78-89`) and applies route rules before protected module content (`src/app/routeAccess.ts:22-90,110-121`). Operator is explicitly blocked from Approvals (`:113`). Unknown route paths default to allowed by routeAccess (`:114-120`), but the registered App route tree has finite module guards and a not-found fallback. Stage 16 completes the route-family cross-check; retain explicit allowlist coverage as defense-in-depth, not a confirmed bypass.

## Stage 3 — Git history and migrations (draft summary)

The 23 incoming commits are attributed in Git to author `orynthLab` with the recorded Deepak email; use Git author metadata, not an assumed display name. Commits cover custom roles/MFA, plant-scoped approvals, password protections, invitations/resets, restricted Auth DB grants, finance exports, punch logs, purchase returns, asset sale approvals, labels/scanning, MRP/vendor ratings, inter-unit GST, stock ageing/OEE/cash purchase/bulk approvals, mailbox, PIN/SSO, AI, late supplies, PPAP/SPC/voice, customer portal, SMS sign-in and local startup documentation. Individual commit timestamps, changed-file status, and diff-supported purpose summaries are recorded in Stage 17.

Migration chain inspected: `0038` widens vendor PAN to text but explicitly does not encrypt existing values; separate CLI is required (`0038_vendor_pan_encrypted.py:1-19`). `0039` adds compound QA ranges, batch measurements, purchase-return tax/issue/apply references and fixed-asset proposed sale value; it backfills purchase-return lines from rejected GRN quantities (`0039_must_gaps.py:12-50`). `0040` adds inter-unit GST/IRN/EWB and journal links; old invoices intentionally have no line/tax backfill (`0040_interunit_gst.py:1-37`). `0041` adds cycle/cavity standards and cash purchase accounting fields/uniqueness (`0041_should_operations.py:8-28`). `0042` adds tenant-RLS schedule sender and mail intake tables (`0042_mailbox.py:12-47`). `0043` adds PPAP/SPC tables, constraints, RLS/grants and the `ppap_element` attachment type (`0043_ppap_spc.py:8-99`). `0044` adds tenant-scoped portal users linked to customer/auth subject (`0044_customer_portal.py:8-30`). Source head is 0044. Live DB revision remains unverified in this audit; owner previously supplied 0044 as historical evidence.

## Preserved findings and known worktree state

The backend worktree remains on `dev`, with `HEAD == origin/dev == 4a41d67c37d51ebf677303738c00a2ba5f9ebb22`. Existing work is preserved: modified `apps/web/package-lock.json`; untracked `.local/`, `ERP shema.sql`, `env.env`, `env1.env`, `env2.env`, and `scripts/dev-start.ps1`. No branch changes, commits, tests, service restarts or database operations were made.

## Initial audit-stage plan (superseded by completed stages below)

The eight-item staged plan originally listed here has been worked through in Stages 4–18. The authoritative final checklist and explicitly unverified limits are at the beginning and end of this report. This historical plan is retained as a record of the audit sequence, not as a list of open sections.
## Stage 4 — Endpoint mapping, batch 1: Administration and approvals

**Batch scope:** Administration and approvals operations listed in the tables below. Other endpoint families are documented in Stages 5–10; this batch covers only Admin and Approvals. The endpoint contract body/response schemas and statuses below come from that live OpenAPI; frontend paths and behavior are source findings, not runtime calls. OpenAPI omits security requirements, so authorization below is attributed to backend dependencies/source, not the document.

### Administration

| Operation | Frontend integration and compatibility | Contract / access evidence |
|---|---|---|
| `GET /admin/users` | Integrated: Users page in `src/modules/admin.tsx`; typed list and paging. | `Page[UserOut]`, 200/422; backend `admin/users.py` management dependency (`admin` permission). |
| `POST /admin/users` | Integrated: Give Access form in `src/modules/admin.tsx`; sends `UserIn`. | 201 `UserOut`, 422; current ERP user creation path. |
| `GET /admin/users/{user_id}` | Integrated: User detail/edit in `src/modules/admin.tsx`. | 200 `UserOut`, 422. |
| `PATCH /admin/users/{user_id}` | Integrated: Edit Access form in `src/modules/admin.tsx`; sends only changed role plus preserved assignments/status per recent frontend fix. | Body `UserPatch`; 200 `UserOut`, 422. |
| `POST /admin/users/invite` | **No caller found.** Existing UI uses `/admin/users`; invite workflow is absent. | Body `UserIn`; 201 `UserOut`, 422. Separate invite flow needed if invitation semantics are required. |
| `POST /admin/users/shop-floor` | **No caller found.** No worker-without-email onboarding form. | `ShopFloorIn` → 201 `UserOut`, 422. |
| `POST /admin/users/{user_id}/reset-password` | **No caller found.** No admin reset-password action found. | 200/422; request has no JSON body in OpenAPI. |
| `GET /admin/roles` | Integrated for role selection and catalog display (`src/modules/admin.tsx` role query). | Role list, 200. Backend `admin/roles.py` management dependency. |
| `GET /admin/roles/{role_id}` | **No caller found.** Role detail endpoint is not used. | 200 `RoleOut`, 422. |
| `POST /admin/roles` | **No caller found.** Roles page (`admin.tsx:189-217`) only searches, lists and compares; no create editor. | `RoleIn` → 201 `RoleOut`; backend validates permission/module codes and blocks ADMIN-only grants (`admin/roles.py:87-94,158-178`). |
| `PATCH /admin/roles/{role_id}` | **No caller found.** No custom-role edit/retire/revive UI. | `RolePatch` → 200 `RoleOut`; ADMIN role and reserved grants are protected in backend source. |
| `GET /admin/modules` | **No caller found.** Role editor/catalog is absent. | 200 string list; management-only. |
| `GET /admin/permissions` | **No caller found.** No permission matrix UI. | 200 permission list including backend `grantable`; management-only. |
| `GET /admin/approval-rules` | Integrated: Admin approval-rules list/detail in `src/modules/admin.tsx`. | 200 rules, 422. |
| `GET /admin/approval-rules/{rule_id}` | Integrated: Rule detail in `admin.tsx`. | 200 `RuleOut`, 422. |
| `POST /admin/approval-rules` | Integrated: create rule route/form in `admin.tsx`. | `RuleIn` → 201 `RuleOut`, 422. |
| `PUT /admin/approval-rules/{rule_id}` | Integrated: edit action explicitly uses PUT (`admin.tsx:294`), matching live method. | `RuleIn` → 200 `RuleOut`, 422. |
| `POST /admin/approval-rules/{rule_id}/retire` | Integrated: retire action in `admin.tsx:295`. | 200 `RuleOut`, 422. |
| `GET /admin/audit-log` | Integrated: Audit page in `admin.tsx` and record activity links. | `Page[AuditEntry]`, 200/422. |
| `GET /admin/settings/{key}/history` | Integrated for business-setting history in `admin.tsx`. | 200 list, 422. |
| `PUT /admin/settings/{key}` | Integrated: admin business-rule update in `admin.tsx`. | `RuleIn` → 200 `RuleOut`, 422. |
| `GET /admin/jobs` | Integrated: admin job monitor (`src/modules/admin-job-monitor.tsx`). | 200 `JobsOut`. |
| `POST /admin/jobs/run` | Integrated: Run Now action in job monitor. | 200; no JSON request schema. This is a write-capable job trigger and was not invoked. |
| `POST /admin/notifications/{notification_id}/retry` | Integrated: retry action in job monitor. | 200; not invoked. |
| `GET /admin/gsp-jobs` | Integrated: GSP job monitor (`admin-job-monitor.tsx`). | 200. |
| `POST /admin/gsp-jobs/{job_id}/retry` | Integrated: retry action in GSP job monitor. | 200; not invoked. |
| `GET /admin/terminals` | **No caller found.** No terminal registration/management page. | 200; backend terminal module is admin-only. |
| `POST /admin/terminals` | **No caller found.** | `TerminalIn` → 201 `NewTerminal`, 422. |
| `POST /admin/terminals/{terminal_id}/disable` | **No caller found.** | 200/422. |
| `GET /admin/portal-users` | **No caller found.** No customer-portal access-management page. | 200; management access. |
| `POST /admin/portal-users` | **No caller found.** | `PortalUserIn` → 201 `PortalUserOut`, 422. |
| `POST /admin/portal-users/{portal_user_id}/deactivate` | **No caller found.** | 200 `PortalUserOut`, 422. |

### Approvals

| Operation | Frontend integration and compatibility | Contract / access evidence |
|---|---|---|
| `GET /approvals` | Integrated: `Inbox` in `src/modules/approvals.tsx:44-47`, sends `scope`, `state`, `limit`, `offset`; response is paged. | `Page[ApprovalSummary]`, 200/422. Backend enforces `approval.view_all` or `approval.override` for `scope=all` and applies plant scope (`workflow/engine.py:373-380`). Frontend intentionally gates All with `approval.view_all` (`approvals.tsx:37-53`). |
| `GET /approvals/count` | Integrated for approval badge/dashboard count via app shell/home call sites; typed count. | 200 `CountOut`. Exact live payload was not fetched with authenticated session. |
| `GET /approvals/{approval_id}` | Integrated: `ApprovalRecord` (`approvals.tsx:156-159`); consumes route, current step, status and submission summary. | 200 `ApprovalDetail`, 422. Submitter may view own record; plant/route checks are in backend. |
| `POST /approvals` | Integrated through typed submit helpers and generic resources for configured workflow document types (`approvals.tsx`, `kit/AutoView.tsx`, module pages). | `SubmitIn` → 201 `ApprovalDetail`, 422. No writes were tested. |
| `POST /approvals/{approval_id}/decide` | Integrated: approve/reject dialog in `approvals.tsx:162-163`; sends decision, note, step and idempotency key. | `DecideIn` → 200 `ApprovalDetail`, 422. Server checks step owner/delegation/plant and blocks self-approval (`workflow/engine.py:269-291`). UI currently displays decisions for any visible pending detail; eligibility button mismatch remains recorded above. |
| `POST /approvals/bulk-approve` | **No caller found.** No bulk approval UI. | `BulkIn` → 200 list, 422. Backend-supported feature is absent from UI. |
| `GET /approvals/delegations` | Integrated: Delegations page (`approvals.tsx:297-300`), uses `all_` query. | 200 list, 422; backend checks `approval.view_all` for all-scope (`workflow/delegation.py:90-97`). |
| `POST /approvals/delegations` | Integrated: delegation form (`approvals.tsx:309-310`). | `DelegationIn` → 201 `DelegationOut`, 422. |
| `POST /approvals/delegations/{delegation_id}/revoke` | Integrated: revoke action (`approvals.tsx:319`); backend restricts to owner or override. | 200 `DelegationOut`, 422. |
| `POST /approvals/sla-sweep` | **No ordinary user-page caller found.** Admin job monitor has scheduled-job controls, but no direct SLA-sweep operation is established by the frontend path scan; treat as operational/internal until confirmed. | 200 object; write-capable maintenance operation; not invoked. |

**Batch 1 conclusion:** Existing users, approval-rule, audit, job-monitor, inbox, detail, decision and delegation flows have matching method/path integrations. Missing user-facing API areas in this batch: custom-role definition management, invitation/shop-floor/reset flows, terminal management, portal-user administration and bulk approvals. The `sla-sweep` operation is classified as operational/internal pending source ownership confirmation, not automatically as a missing user feature.

### Batch 1 remaining precision limits

The frontend’s bundled OpenAPI is stale for the 64 new operations, and this batch’s component payload/response checks are source/contract-based. Exact authenticated payloads, permissions for a specific logged-in account, and plant data remain unverified. OpenAPI omits auth status codes and security declarations, so 401/403/404/409 eligibility cannot be proven from OpenAPI alone.

## Stage 5 — Endpoint mapping, batch 2: inventory, labels, procurement and product (draft)

This is a source/contract crosswalk from the current running API OpenAPI GET and production frontend source scan. It does not call business endpoints. “Caller” means source contains the matching path template or a path pattern with its parameter slots; generic schema pages are included when they declare the endpoint. “Bundle” compares the method/path plus request schema reference and successful response schema reference. OpenAPI has no per-operation security declaration; endpoint-specific permission verification remains tied to backend route dependencies and is recorded separately where confirmed.

| Method and backend path | Operation / params / body → response | Frontend caller (file:line) | Bundled contract / compatibility |
|---|---|---|---|
| `GET /api/v1/inventory/ageing` | Ageing; params `unit_id:query, buckets:query`; `—` → `AgeingOut`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/inventory/counts` | List Counts; params `status:query, store_id:query, limit:query, offset:query`; `—` → `Page_CountSummary_`; declared responses `200,422` | src/api/schema.d.ts:1976 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/counts` | Start Count; params `—`; `CountIn` → `heyyerp_api__inventory__counts__CountOut`; declared responses `201,422` | src/api/schema.d.ts:1976 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/counts/{count_id}` | Get Count; params `count_id:path`; `—` → `heyyerp_api__inventory__counts__CountOut`; declared responses `200,422` | src/api/schema.d.ts:1994 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/counts/{count_id}/cancel` | Cancel Count; params `count_id:path`; `—` → `heyyerp_api__inventory__counts__CountOut`; declared responses `200,422` | src/api/schema.d.ts:2028 | PRESENT; body/response refs match |
| `PUT /api/v1/inventory/counts/{count_id}/lines` | Enter Counts; params `count_id:path`; `CountedIn` → `heyyerp_api__inventory__counts__CountOut`; declared responses `200,422` | src/api/schema.d.ts:2011 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/counts/{count_id}/recount` | Recount; params `count_id:path`; `—` → `heyyerp_api__inventory__counts__CountOut`; declared responses `201,422` | src/api/schema.d.ts:2045 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/counts/{count_id}/scan` | Count By Scan; params `count_id:path`; `ScanIn` → `heyyerp_api__inventory__counts__CountOut`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `POST /api/v1/inventory/counts/{count_id}/submit` | Submit Count; params `count_id:path`; `—` → `heyyerp_api__inventory__counts__CountOut`; declared responses `200,422` | src/api/schema.d.ts:2065 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/expiring` | Expiring; params `within_days:query, include_expired:query`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:1689, src/pages/Home.tsx:136 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `POST /api/v1/inventory/grn-lines/{grn_line_id}/inspect` | Inspect Line; params `grn_line_id:path`; `InspectIn` → `GrnOut`; declared responses `200,422` | src/api/schema.d.ts:1575 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/grns` | List Grns; params `po_id:query, status:query, limit:query, offset:query`; `—` → `Page_GrnSummary_`; declared responses `200,422` | src/api/schema.d.ts:1537 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/grns` | Create Grn; params `—`; `GrnIn` → `GrnOut`; declared responses `201,422` | src/api/schema.d.ts:1537 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/grns/{grn_id}` | Get Grn; params `grn_id:path`; `—` → `GrnOut`; declared responses `200,422` | src/api/schema.d.ts:1558 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/issues` | List Issues; params `store_id:query, limit:query, offset:query`; `—` → `Page_IssueSummary_`; declared responses `200,422` | src/api/schema.d.ts:1751 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/issues` | Create Issue; params `—`; `IssueIn` → `IssueOut`; declared responses `201,422` | src/api/schema.d.ts:1751 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/issues/{issue_id}` | Get Issue; params `issue_id:path`; `—` → `IssueOut`; declared responses `200,422` | src/api/schema.d.ts:1789 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/issues/plan` | Plan Issue; params `—`; `heyyerp_api__inventory__issues__PlanIn` → `Plan`; declared responses `200,422` | src/api/schema.d.ts:1751 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/lots/{lot_id}` | Get Lot; params `lot_id:path`; `—` → `StockRow`; declared responses `200,422` | src/api/schema.d.ts:1615 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/lots/{lot_id}/quarantine` | Quarantine; params `lot_id:path`; `QuarantineIn` → `StockRow`; declared responses `200,422` | src/api/schema.d.ts:1632 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/lots/{lot_id}/trace` | Trace Lot; params `lot_id:path`; `—` → `Trace`; declared responses `200,422` | src/api/schema.d.ts:1956 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/lots/{lot_id}/unquarantine` | Unquarantine; params `lot_id:path`; `QuarantineIn` → `StockRow`; declared responses `200,422` | src/api/schema.d.ts:1652 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/purchase-returns` | List Returns; params `vendor_id:query, status:query, limit:query, offset:query`; `—` → `Page_ReturnSummary_`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/inventory/purchase-returns/{return_id}` | Get Return; params `return_id:path`; `—` → `heyyerp_api__inventory__returns__ReturnOut`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `POST /api/v1/inventory/purchase-returns/{return_id}/apply` | Apply Debit Note; params `return_id:path`; `heyyerp_api__inventory__returns__ApplyIn` → `heyyerp_api__inventory__returns__ReturnOut`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `POST /api/v1/inventory/purchase-returns/{return_id}/debit-note` | Issue Debit Note; params `return_id:path`; `—` → `heyyerp_api__inventory__returns__ReturnOut`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/inventory/reconciliation` | Reconciliation; params `—`; `—` → `Reconciliation`; declared responses `200` | src/api/schema.d.ts:1731 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/reorder` | Reorder; params `unit_id:query`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:1709, src/pages/Home.tsx:131 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `GET /api/v1/inventory/reservations` | List Reservations; params `reference_type:query, reference:query, status:query`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:1806 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `POST /api/v1/inventory/reservations` | Reserve Stock; params `—`; `ReserveIn` → `array`; declared responses `201,422` | src/api/schema.d.ts:1806 | PRESENT; schema-ref drift FE(ReserveIn → —), API(ReserveIn → array) |
| `DELETE /api/v1/inventory/reservations/{reservation_id}` | Release One; params `reservation_id:path`; `—` → `—`; declared responses `204,422` | src/api/schema.d.ts:1827 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/reservations/release` | Release Reference; params `—`; `ReservationRef` → `object`; declared responses `200,422` | src/api/schema.d.ts:1844 | PRESENT; schema-ref drift FE(ReservationRef → —), API(ReservationRef → object) |
| `GET /api/v1/inventory/scan` | Scan; params `code:query, store_id:query`; `—` → `array`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/inventory/stock` | Stock; params `unit_id:query, store_id:query, item_id:query, lot_status:query, in_stock_only:query, limit:query, offset:query`; `—` → `Page_StockRow_`; declared responses `200,422` | src/api/schema.d.ts:1595, src/pages/Home.tsx:176 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/transfers` | List Transfers; params `status:query, store_id:query, limit:query, offset:query`; `—` → `Page_TransferSummary_`; declared responses `200,422` | src/api/schema.d.ts:1864 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/transfers` | Create Transfer; params `—`; `TransferIn` → `TransferOut`; declared responses `201,422` | src/api/schema.d.ts:1864 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/transfers/{transfer_id}` | Get Transfer; params `transfer_id:path`; `—` → `TransferOut`; declared responses `200,422` | src/api/schema.d.ts:1882 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/transfers/{transfer_id}/cancel` | Cancel Transfer; params `transfer_id:path`; `—` → `TransferOut`; declared responses `200,422` | src/api/schema.d.ts:1899 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/transfers/{transfer_id}/dispatch` | Dispatch Transfer; params `transfer_id:path`; `—` → `TransferOut`; declared responses `200,422` | src/api/schema.d.ts:1916 | PRESENT; body/response refs match |
| `POST /api/v1/inventory/transfers/{transfer_id}/receive` | Receive Transfer; params `transfer_id:path`; `—` → `TransferOut`; declared responses `200,422` | src/api/schema.d.ts:1936 | PRESENT; body/response refs match |
| `GET /api/v1/inventory/valuation` | Valuation; params `unit_id:query`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:1669 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `GET /api/v1/labels/{kind}/{subject_id}` | Print Label; params `kind:path, subject_id:path, format:query, copies:query`; `—` → `—`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/procurement/cash-purchases` | Listing; params `unit_id:query, status:query, limit:query, offset:query`; `—` → `Page_CashOut_`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `POST /api/v1/procurement/cash-purchases` | Record; params `—`; `CashIn` → `CashOut`; declared responses `201,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/procurement/cash-purchases/{purchase_id}` | Get One; params `purchase_id:path`; `—` → `CashOut`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `POST /api/v1/procurement/cash-purchases/{purchase_id}/cancel` | Cancel; params `purchase_id:path`; `heyyerp_api__procurement__cash__CancelIn` → `CashOut`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/procurement/indents` | List Indents; params `status:query, indent_type:query, unit_id:query, mine:query, limit:query, offset:query`; `—` → `Page_IndentSummary_`; declared responses `200,422` | src/api/schema.d.ts:1129, src/pages/Home.tsx:166 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/indents` | Create Indent; params `—`; `IndentIn` → `IndentOut`; declared responses `201,422` | src/api/schema.d.ts:1129, src/pages/Home.tsx:166 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/indents/{indent_id}` | Get Indent; params `indent_id:path`; `—` → `IndentOut`; declared responses `200,422` | src/api/schema.d.ts:1147 | PRESENT; body/response refs match |
| `PUT /api/v1/procurement/indents/{indent_id}` | Update Indent; params `indent_id:path`; `IndentUpdate` → `IndentOut`; declared responses `200,422` | src/api/schema.d.ts:1147 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/indents/{indent_id}/cancel` | Cancel Indent; params `indent_id:path`; `—` → `IndentOut`; declared responses `200,422` | src/api/schema.d.ts:1188 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/indents/{indent_id}/submit` | Submit Indent; params `indent_id:path`; `—` → `IndentOut`; declared responses `200,422` | src/api/schema.d.ts:1168 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/late-supplies` | Late Supplies; params `unit_id:query, min_days_late:query`; `—` → `array`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/procurement/purchase-orders` | List Pos; params `status:query, vendor_id:query, unit_id:query, limit:query, offset:query`; `—` → `Page_PoSummary_`; declared responses `200,422` | src/api/schema.d.ts:1338, src/pages/Home.tsx:126 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/purchase-orders` | Create Po; params `—`; `PoIn` → `PoOut`; declared responses `201,422` | src/api/schema.d.ts:1338, src/pages/Home.tsx:126 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/purchase-orders/{po_id}` | Get Po; params `po_id:path`; `—` → `PoOut`; declared responses `200,422` | src/api/schema.d.ts:1376 | PRESENT; body/response refs match |
| `PUT /api/v1/procurement/purchase-orders/{po_id}` | Update Po; params `po_id:path`; `PoUpdate` → `PoOut`; declared responses `200,422` | src/api/schema.d.ts:1376 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/purchase-orders/{po_id}/cancel` | Cancel Po; params `po_id:path`; `—` → `PoOut`; declared responses `200,422` | src/api/schema.d.ts:1497 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/purchase-orders/{po_id}/close` | Close Po; params `po_id:path`; `—` → `PoOut`; declared responses `200,422` | src/api/schema.d.ts:1517 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/purchase-orders/{po_id}/history` | History; params `po_id:path`; `—` → `History`; declared responses `200,422` | src/api/schema.d.ts:1417 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/purchase-orders/{po_id}/receiving` | Receiving View; params `po_id:path`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:1397 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `POST /api/v1/procurement/purchase-orders/{po_id}/submit` | Submit Po; params `po_id:path`; `—` → `PoOut`; declared responses `200,422` | src/api/schema.d.ts:1477 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/purchase-orders/from-indents` | Create From Indents; params `—`; `FromIndentsIn` → `PoOut`; declared responses `201,422` | src/api/schema.d.ts:1437 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/purchase-orders/late-lines` | Late Lines; params `—`; `—` → `array`; declared responses `200` | src/api/schema.d.ts:1356, src/pages/Home.tsx:126 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `GET /api/v1/procurement/rfqs` | List Rfqs; params `status:query, unit_id:query, limit:query, offset:query`; `—` → `Page_RfqSummary_`; declared responses `200,422` | src/api/schema.d.ts:1208 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/rfqs` | Create Rfq; params `—`; `RfqIn` → `RfqOut`; declared responses `201,422` | src/api/schema.d.ts:1208 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/rfqs/{rfq_id}` | Get Rfq; params `rfq_id:path`; `—` → `RfqOut`; declared responses `200,422` | src/api/schema.d.ts:1226 | PRESENT; body/response refs match |
| `PUT /api/v1/procurement/rfqs/{rfq_id}` | Update Rfq; params `rfq_id:path`; `RfqUpdate` → `RfqOut`; declared responses `200,422` | src/api/schema.d.ts:1226 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/rfqs/{rfq_id}/award` | Award Rfq; params `rfq_id:path`; `AwardIn` → `PoOut`; declared responses `201,422` | src/api/schema.d.ts:1457 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/rfqs/{rfq_id}/cancel` | Cancel Rfq; params `rfq_id:path`; `—` → `RfqOut`; declared responses `200,422` | src/api/schema.d.ts:1281 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/rfqs/{rfq_id}/comparison` | Comparison; params `rfq_id:path`; `—` → `Comparison`; declared responses `200,422` | src/api/schema.d.ts:1318 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/rfqs/{rfq_id}/quotes` | Record Quote; params `rfq_id:path`; `heyyerp_api__procurement__rfq__QuoteIn` → `RfqOut`; declared responses `201,422` | src/api/schema.d.ts:1298 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/rfqs/{rfq_id}/send` | Send Rfq; params `rfq_id:path`; `—` → `RfqOut`; declared responses `200,422` | src/api/schema.d.ts:1264 | PRESENT; body/response refs match |
| `POST /api/v1/procurement/rfqs/{rfq_id}/vendors` | Invite Vendors; params `rfq_id:path`; `InviteIn` → `RfqOut`; declared responses `200,422` | src/api/schema.d.ts:1247 | PRESENT; body/response refs match |
| `GET /api/v1/procurement/vendor-ratings` | Vendor Ratings; params `unit_id:query, vendor_id:query, days:query`; `—` → `array`; declared responses `200,422` | No exact/template path hit; manual helper/feature review required | ABSENT |
| `GET /api/v1/product/boms` | List Boms; params `item_id:query, status:query, limit:query, offset:query`; `—` → `Page_BomOut_`; declared responses `200,422` | src/api/schema.d.ts:971 | PRESENT; body/response refs match |
| `POST /api/v1/product/boms` | Create Bom; params `—`; `BomCreate` → `BomOut`; declared responses `201,422` | src/api/schema.d.ts:971 | PRESENT; body/response refs match |
| `GET /api/v1/product/boms/{bom_id}` | Get Bom; params `bom_id:path`; `—` → `BomOut`; declared responses `200,422` | src/api/schema.d.ts:992 | PRESENT; body/response refs match |
| `PUT /api/v1/product/boms/{bom_id}/lines` | Set Lines; params `bom_id:path`; `LinesIn` → `BomOut`; declared responses `200,422` | src/api/schema.d.ts:1009 | PRESENT; body/response refs match |
| `POST /api/v1/product/boms/{bom_id}/revise` | Revise Bom; params `bom_id:path`; `—` → `BomOut`; declared responses `201,422` | src/api/schema.d.ts:1029 | PRESENT; body/response refs match |
| `POST /api/v1/product/boms/{bom_id}/submit` | Submit Bom; params `bom_id:path`; `heyyerp_api__product__bom__SubmitIn` → `BomOut`; declared responses `200,422` | src/api/schema.d.ts:1049 | PRESENT; body/response refs match |
| `DELETE /api/v1/product/customer-parts/{xref_id}` | Remove Part; params `xref_id:path`; `—` → `—`; declared responses `204,422` | src/api/schema.d.ts:859 | PRESENT; body/response refs match |
| `GET /api/v1/product/items` | List Items; params `item_type:query, active:query, category_id:query, unit_id:query, q:query, limit:query, offset:query`; `—` → `Page_ItemOut_`; declared responses `200,422` | src/api/schema.d.ts:720 | PRESENT; body/response refs match |
| `POST /api/v1/product/items` | Create Item; params `—`; `ItemIn` → `ItemOut`; declared responses `201,422` | src/api/schema.d.ts:720 | PRESENT; body/response refs match |
| `GET /api/v1/product/items/{item_id}` | Get Item; params `item_id:path`; `—` → `ItemOut`; declared responses `200,422` | src/api/schema.d.ts:741 | PRESENT; body/response refs match |
| `PATCH /api/v1/product/items/{item_id}` | Update Item; params `item_id:path`; `ItemPatch` → `ItemOut`; declared responses `200,422` | src/api/schema.d.ts:741 | PRESENT; body/response refs match |
| `GET /api/v1/product/items/{item_id}/customer-parts` | List Parts; params `item_id:path`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:838 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `POST /api/v1/product/items/{item_id}/customer-parts` | Add Part; params `item_id:path`; `PartIn` → `PartOut`; declared responses `201,422` | src/api/schema.d.ts:838 | PRESENT; body/response refs match |
| `GET /api/v1/product/items/{item_id}/effective-bom` | Effective Bom; params `item_id:path, on:query`; `—` → `BomOut`; declared responses `200,422` | src/api/schema.d.ts:1069 | PRESENT; body/response refs match |
| `GET /api/v1/product/items/{item_id}/engineering-changes` | Engineering Changes; params `item_id:path`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:1089 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `GET /api/v1/product/items/{item_id}/policies` | List Policies; params `item_id:path`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:759 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `DELETE /api/v1/product/items/{item_id}/policies/{unit_id}` | Remove Policy; params `item_id:path, unit_id:path`; `—` → `—`; declared responses `204,422` | src/api/schema.d.ts:776 | PRESENT; body/response refs match |
| `PUT /api/v1/product/items/{item_id}/policies/{unit_id}` | Set Policy; params `item_id:path, unit_id:path`; `PolicyIn` → `PolicyOut`; declared responses `200,422` | src/api/schema.d.ts:776 | PRESENT; body/response refs match |
| `GET /api/v1/product/items/{item_id}/specs` | List Specs; params `item_id:path`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:800 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `DELETE /api/v1/product/items/{item_id}/specs/{name}` | Remove Spec; params `item_id:path, name:path`; `—` → `—`; declared responses `204,422` | src/api/schema.d.ts:817 | PRESENT; body/response refs match |
| `PUT /api/v1/product/items/{item_id}/specs/{name}` | Set Spec; params `item_id:path, name:path`; `SpecIn` → `SpecOut`; declared responses `200,422` | src/api/schema.d.ts:817 | PRESENT; body/response refs match |
| `GET /api/v1/product/items/{item_id}/where-used` | Where Used; params `item_id:path`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:1109 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `GET /api/v1/product/routes` | List Routes; params `active:query`; `—` → `array`; declared responses `200,422` | src/api/schema.d.ts:876 | PRESENT; schema-ref drift FE(— → —), API(— → array) |
| `POST /api/v1/product/routes` | Create Route; params `—`; `RouteIn` → `RouteOut`; declared responses `201,422` | src/api/schema.d.ts:876 | PRESENT; body/response refs match |
| `GET /api/v1/product/routes/{route_id}` | Get Route; params `route_id:path`; `—` → `RouteOut`; declared responses `200,422` | src/api/schema.d.ts:914 | PRESENT; body/response refs match |
| `POST /api/v1/product/routes/{route_id}/retire` | Retire Route; params `route_id:path`; `—` → `RouteOut`; declared responses `200,422` | src/api/schema.d.ts:951 | PRESENT; body/response refs match |
| `POST /api/v1/product/routes/{route_id}/revise` | Revise Route; params `route_id:path`; `RevisionIn` → `RouteOut`; declared responses `201,422` | src/api/schema.d.ts:931 | PRESENT; body/response refs match |
| `GET /api/v1/product/routes/by-code/{code}` | Active Route; params `code:path`; `—` → `RouteOut`; declared responses `200,422` | src/api/schema.d.ts:897 | PRESENT; body/response refs match |

**Batch accounting:** 103 OpenAPI operations are covered in this batch across inventory, labels, procurement and product route families.

**Interpretation limits:** an exact path hit establishes a source reference, not runtime success or permission for a particular account. A missing literal hit is not automatically a missing feature: shared helper-built URLs need manual confirmation. Request/response schema-reference equality is only a first compatibility check; nested object/property differences are handled in the schema-drift register. No write-capable operation was invoked.

## Stage 6 — Endpoint mapping, batch 3: manufacturing and quality (draft)

The table is generated from the live API OpenAPI GET and updated frontend production source paths. It records method/path, summary, parameter names, request/success schema references, declared responses, source path hits and whether the bundled FE contract has matching schema references. This is not a business-endpoint runtime test.

| Method and backend path | Operation / params / body → response | Frontend caller (file:line) | Bundled contract / compatibility |
|---|---|---|---|
| `GET /api/v1/manufacturing/batches` | List Batches; params `compound_id:query, status:query, limit:query, offset:query`; `—` -> `Page_BatchSummary_`; responses 200,422 | src/api/schema.d.ts:2118 | PRESENT; refs match |
| `POST /api/v1/manufacturing/batches` | Weigh Batch; params `—`; `BatchIn` -> `BatchOut`; responses 201,422 | src/api/schema.d.ts:2118 | PRESENT; refs match |
| `GET /api/v1/manufacturing/batches/{batch_id}` | Get Batch; params `batch_id:path`; `—` -> `BatchOut`; responses 200,422 | src/api/schema.d.ts:2139 | PRESENT; refs match |
| `POST /api/v1/manufacturing/batches/{batch_id}/mixed` | Finish Mixing; params `batch_id:path`; `—` -> `BatchOut`; responses 200,422 | src/api/schema.d.ts:2173 | PRESENT; refs match |
| `POST /api/v1/manufacturing/batches/{batch_id}/qa` | Decide Qa; params `batch_id:path`; `QaIn` -> `BatchOut`; responses 200,422 | src/api/schema.d.ts:2193 | PRESENT; refs match |
| `POST /api/v1/manufacturing/batches/{batch_id}/start-mixing` | Start Mixing; params `batch_id:path`; `—` -> `BatchOut`; responses 200,422 | src/api/schema.d.ts:2156 | PRESENT; refs match |
| `GET /api/v1/manufacturing/batches/{batch_id}/used-in` | Batch Used In; params `batch_id:path`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:2489 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/manufacturing/compounds` | List Compounds; params `lane:query, active:query, limit:query, offset:query`; `—` -> `Page_CompoundOut_`; responses 200,422 | src/api/schema.d.ts:2082 | PRESENT; refs match |
| `POST /api/v1/manufacturing/compounds` | Create Compound; params `—`; `CompoundIn` -> `CompoundOut`; responses 201,422 | src/api/schema.d.ts:2082 | PRESENT; refs match |
| `GET /api/v1/manufacturing/compounds/{compound_id}` | Get Compound; params `compound_id:path`; `—` -> `CompoundOut`; responses 200,422 | src/api/schema.d.ts:2100 | PRESENT; refs match |
| `PATCH /api/v1/manufacturing/compounds/{compound_id}` | Update Compound; params `compound_id:path`; `CompoundPatch` -> `CompoundOut`; responses 200,422 | src/api/schema.d.ts:2100 | PRESENT; refs match |
| `GET /api/v1/manufacturing/compounds/{compound_id}/available` | Available; params `compound_id:path, unit_id:query`; `—` -> `Available`; responses 200,422 | src/api/schema.d.ts:2213 | PRESENT; refs match |
| `GET /api/v1/manufacturing/lots` | List Lots; params `work_order_id:query, status:query, stage:query, limit:query, offset:query`; `—` -> `Page_LotSummary_`; responses 200,422 | src/api/schema.d.ts:2391 | PRESENT; refs match |
| `POST /api/v1/manufacturing/lots` | Start Lot; params `—`; `LotIn` -> `LotOut`; responses 201,422 | src/api/schema.d.ts:2391 | PRESENT; refs match |
| `GET /api/v1/manufacturing/lots/{prod_lot_id}` | Get Lot; params `prod_lot_id:path`; `—` -> `LotOut`; responses 200,422 | src/api/schema.d.ts:2412 | PRESENT; refs match |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/move` | Move Lot; params `prod_lot_id:path`; `MoveIn` -> `LotOut`; responses 200,422 | src/api/schema.d.ts:2429 | PRESENT; refs match |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/pack` | Pack Lot; params `prod_lot_id:path`; `PackIn` -> `LotOut`; responses 200,422 | src/api/schema.d.ts:2449 | PRESENT; refs match |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/return-material` | Return Material; params `prod_lot_id:path`; `heyyerp_api__manufacturing__shopfloor__ReturnIn` -> `LotOut`; responses 200,422 | src/api/schema.d.ts:2587 | PRESENT; refs match |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/rework` | Rework Lot; params `prod_lot_id:path`; `ReworkIn` -> `LotOut`; responses 200,422 | src/api/schema.d.ts:2567 | PRESENT; refs match |
| `GET /api/v1/manufacturing/lots/{prod_lot_id}/trace` | Trace Lot; params `prod_lot_id:path`; `—` -> `object`; responses 200,422 | src/api/schema.d.ts:2469 | PRESENT; ref drift FE(— -> —), API(— -> object) |
| `GET /api/v1/manufacturing/machines` | List Machines; params `unit_id:query, active:query, limit:query, offset:query`; `—` -> `Page_MachineOut_`; responses 200,422 | src/api/schema.d.ts:2233 | PRESENT; refs match |
| `POST /api/v1/manufacturing/machines` | Create Machine; params `—`; `MachineIn` -> `MachineOut`; responses 201,422 | src/api/schema.d.ts:2233 | PRESENT; refs match |
| `GET /api/v1/manufacturing/machines/{machine_id}` | Get Machine; params `machine_id:path`; `—` -> `MachineOut`; responses 200,422 | src/api/schema.d.ts:2251 | PRESENT; refs match |
| `PATCH /api/v1/manufacturing/machines/{machine_id}` | Update Machine; params `machine_id:path`; `MachinePatch` -> `MachineOut`; responses 200,422 | src/api/schema.d.ts:2251 | PRESENT; refs match |
| `GET /api/v1/manufacturing/moulds` | List Moulds; params `unit_id:query, active:query, limit:query, offset:query`; `—` -> `Page_MouldOut_`; responses 200,422 | src/api/schema.d.ts:2269 | PRESENT; refs match |
| `POST /api/v1/manufacturing/moulds` | Create Mould; params `—`; `MouldIn` -> `MouldOut`; responses 201,422 | src/api/schema.d.ts:2269 | PRESENT; refs match |
| `GET /api/v1/manufacturing/moulds/{mould_id}` | Get Mould; params `mould_id:path`; `—` -> `MouldOut`; responses 200,422 | src/api/schema.d.ts:2287 | PRESENT; refs match |
| `PATCH /api/v1/manufacturing/moulds/{mould_id}` | Update Mould; params `mould_id:path`; `MouldPatch` -> `MouldOut`; responses 200,422 | src/api/schema.d.ts:2287 | PRESENT; refs match |
| `GET /api/v1/manufacturing/mrp` | Get Plan; params `unit_id:query, horizon_days:query`; `—` -> `heyyerp_api__manufacturing__mrp__PlanOut`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/manufacturing/mrp/indents` | Raise Indents; params `—`; `IndentRequest` -> `array`; responses 201,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `GET /api/v1/manufacturing/oee` | Oee; params `date_from:query, date_to:query, unit_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:2547 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/manufacturing/reconciliation` | Reconcile Lots; params `unit_id:query`; `—` -> `LotReconciliation`; responses 200,422 | src/api/schema.d.ts:2627 | PRESENT; refs match |
| `GET /api/v1/manufacturing/shift-entries` | List Shifts; params `work_order_id:query, machine_id:query, date_from:query, date_to:query, limit:query, offset:query`; `—` -> `Page_ShiftOut_`; responses 200,422 | src/api/schema.d.ts:2509, src/pages/Home.tsx:151 | PRESENT; refs match |
| `POST /api/v1/manufacturing/shift-entries` | Record Shift; params `—`; `heyyerp_api__manufacturing__shopfloor__ShiftIn` -> `heyyerp_api__manufacturing__shopfloor__ShiftOut`; responses 201,422 | src/api/schema.d.ts:2509, src/pages/Home.tsx:151 | PRESENT; refs match |
| `GET /api/v1/manufacturing/shift-entries/missing` | Missing Entries; params `work_date:query, shift_code:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:2527 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/manufacturing/shift-entries/voice` | From Voice; params `—`; `VoiceIn` -> `VoiceDraft`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `GET /api/v1/manufacturing/wip` | Work In Progress; params `unit_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:2607, src/pages/Home.tsx:141 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/manufacturing/work-orders` | List Work Orders; params `status:query, unit_id:query, item_id:query, limit:query, offset:query`; `—` -> `Page_WorkOrderSummary_`; responses 200,422 | src/api/schema.d.ts:2305, src/pages/Home.tsx:146 | PRESENT; refs match |
| `POST /api/v1/manufacturing/work-orders` | Create Work Order; params `—`; `WorkOrderIn` -> `WorkOrderOut`; responses 201,422 | src/api/schema.d.ts:2305, src/pages/Home.tsx:146 | PRESENT; refs match |
| `GET /api/v1/manufacturing/work-orders/{work_order_id}` | Get Work Order; params `work_order_id:path`; `—` -> `WorkOrderOut`; responses 200,422 | src/api/schema.d.ts:2323 | PRESENT; refs match |
| `POST /api/v1/manufacturing/work-orders/{work_order_id}/cancel` | Cancel Work Order; params `work_order_id:path`; `—` -> `WorkOrderOut`; responses 200,422 | src/api/schema.d.ts:2357 | PRESENT; refs match |
| `POST /api/v1/manufacturing/work-orders/{work_order_id}/complete` | Complete Work Order; params `work_order_id:path`; `—` -> `WorkOrderOut`; responses 200,422 | src/api/schema.d.ts:2374 | PRESENT; refs match |
| `GET /api/v1/manufacturing/work-orders/{work_order_id}/material-variance` | Material Variance; params `work_order_id:path`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:2647 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/manufacturing/work-orders/{work_order_id}/release` | Release Work Order; params `work_order_id:path`; `—` -> `WorkOrderOut`; responses 200,422 | src/api/schema.d.ts:2340 | PRESENT; refs match |
| `GET /api/v1/quality/calibration/due` | Calibration Alerts; params `within_days:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:2830 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/quality/holds` | List Holds; params `active:query, subject_type:query, subject_id:query, limit:query, offset:query`; `—` -> `Page_HoldOut_`; responses 200,422 | src/api/schema.d.ts:2850 | PRESENT; refs match |
| `POST /api/v1/quality/holds` | Place Hold; params `—`; `HoldIn` -> `HoldOut`; responses 201,422 | src/api/schema.d.ts:2850 | PRESENT; refs match |
| `GET /api/v1/quality/holds/{hold_id}` | Get Hold; params `hold_id:path`; `—` -> `HoldOut`; responses 200,422 | src/api/schema.d.ts:2868 | PRESENT; refs match |
| `POST /api/v1/quality/holds/{hold_id}/release` | Release Hold; params `hold_id:path`; `ReleaseIn` -> `HoldOut`; responses 200,422 | src/api/schema.d.ts:2868 | PRESENT; refs match |
| `GET /api/v1/quality/inspections` | List Inspections; params `subject_type:query, subject_id:query, kind:query, result:query, limit:query, offset:query`; `—` -> `Page_InspectionSummary_`; responses 200,422 | src/api/schema.d.ts:2722, src/pages/Home.tsx:156 | PRESENT; refs match |
| `POST /api/v1/quality/inspections` | Record Inspection; params `—`; `InspectionIn` -> `InspectionOut`; responses 201,422 | src/api/schema.d.ts:2722, src/pages/Home.tsx:156 | PRESENT; refs match |
| `GET /api/v1/quality/inspections/{inspection_id}` | Get Inspection; params `inspection_id:path`; `—` -> `InspectionOut`; responses 200,422 | src/api/schema.d.ts:2740 | PRESENT; refs match |
| `GET /api/v1/quality/instruments` | List Instruments; params `unit_id:query, calibration_status:query, active:query, limit:query, offset:query`; `—` -> `Page_InstrumentOut_`; responses 200,422 | src/api/schema.d.ts:2777 | PRESENT; refs match |
| `POST /api/v1/quality/instruments` | Create Instrument; params `—`; `InstrumentIn` -> `InstrumentOut`; responses 201,422 | src/api/schema.d.ts:2777 | PRESENT; refs match |
| `GET /api/v1/quality/instruments/{instrument_id}` | Get Instrument; params `instrument_id:path`; `—` -> `InstrumentOut`; responses 200,422 | src/api/schema.d.ts:2795 | PRESENT; refs match |
| `PATCH /api/v1/quality/instruments/{instrument_id}` | Update Instrument; params `instrument_id:path`; `InstrumentPatch` -> `InstrumentOut`; responses 200,422 | src/api/schema.d.ts:2795 | PRESENT; refs match |
| `POST /api/v1/quality/instruments/{instrument_id}/calibrations` | Record Calibration; params `instrument_id:path`; `CalibrationIn` -> `InstrumentOut`; responses 201,422 | src/api/schema.d.ts:2813 | PRESENT; refs match |
| `GET /api/v1/quality/ncrs` | List Ncrs; params `status:query, source_type:query, severity:query, limit:query, offset:query`; `—` -> `Page_NcrSummary_`; responses 200,422 | src/api/schema.d.ts:2902, src/pages/Home.tsx:161 | PRESENT; refs match |
| `POST /api/v1/quality/ncrs` | Raise Ncr; params `—`; `NcrIn` -> `NcrOut`; responses 201,422 | src/api/schema.d.ts:2902, src/pages/Home.tsx:161 | PRESENT; refs match |
| `GET /api/v1/quality/ncrs/{ncr_id}` | Get Ncr; params `ncr_id:path`; `—` -> `NcrOut`; responses 200,422 | src/api/schema.d.ts:2920 | PRESENT; refs match |
| `POST /api/v1/quality/ncrs/{ncr_id}/cancel` | Cancel Ncr; params `ncr_id:path`; `—` -> `NcrOut`; responses 200,422 | src/api/schema.d.ts:2994 | PRESENT; refs match |
| `POST /api/v1/quality/ncrs/{ncr_id}/close` | Close Ncr; params `ncr_id:path`; `—` -> `NcrOut`; responses 200,422 | src/api/schema.d.ts:2977 | PRESENT; refs match |
| `POST /api/v1/quality/ncrs/{ncr_id}/disposition` | Decide Disposition; params `ncr_id:path`; `DispositionIn` -> `NcrOut`; responses 200,422 | src/api/schema.d.ts:2957 | PRESENT; refs match |
| `PATCH /api/v1/quality/ncrs/{ncr_id}/steps/{step_code}` | Update Step; params `ncr_id:path, step_code:path`; `heyyerp_api__quality__ncr__StepIn` -> `NcrOut`; responses 200,422 | src/api/schema.d.ts:2937 | PRESENT; refs match |
| `GET /api/v1/quality/plans` | List Plans; params `item_id:query, kind:query, active:query, limit:query, offset:query`; `—` -> `heyyerp_api__masters__common__Page_PlanOut___1`; responses 200,422 | src/api/schema.d.ts:2667 | PRESENT; refs match |
| `POST /api/v1/quality/plans` | Create Plan; params `—`; `heyyerp_api__quality__inspections__PlanIn` -> `heyyerp_api__quality__inspections__PlanOut`; responses 201,422 | src/api/schema.d.ts:2667 | PRESENT; refs match |
| `GET /api/v1/quality/plans/{plan_id}` | Get Plan; params `plan_id:path`; `—` -> `heyyerp_api__quality__inspections__PlanOut`; responses 200,422 | src/api/schema.d.ts:2688 | PRESENT; refs match |
| `POST /api/v1/quality/plans/{plan_id}/retire` | Retire Plan; params `plan_id:path`; `—` -> `heyyerp_api__quality__inspections__PlanOut`; responses 200,422 | src/api/schema.d.ts:2705 | PRESENT; refs match |
| `GET /api/v1/quality/ppap` | Listing; params `customer_id:query, item_id:query, status:query, limit:query, offset:query`; `—` -> `Page_PpapSummary_`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/quality/ppap` | Create; params `—`; `PpapIn` -> `PpapOut`; responses 201,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `GET /api/v1/quality/ppap/{ppap_id}` | Get One; params `ppap_id:path`; `—` -> `PpapOut`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/quality/ppap/{ppap_id}/decision` | Decision; params `ppap_id:path`; `heyyerp_api__quality__ppap__DecisionIn` -> `PpapOut`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/quality/ppap/{ppap_id}/elements/{element_no}` | Set Element; params `ppap_id:path, element_no:path`; `ElementIn` -> `PpapOut`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/quality/ppap/{ppap_id}/submit` | Submit; params `ppap_id:path`; `—` -> `PpapOut`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `GET /api/v1/quality/queue` | Qa Queue; params `subject_type:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:2757, src/lib/queries.ts:6 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/quality/spc/characteristics` | List Characteristics; params `item_id:query, limit:query, offset:query`; `—` -> `Page_CharacteristicOut_`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/quality/spc/characteristics` | Create Characteristic; params `—`; `CharacteristicIn` -> `CharacteristicOut`; responses 201,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `GET /api/v1/quality/spc/characteristics/{characteristic_id}/chart` | Chart; params `characteristic_id:path, last:query`; `—` -> `ChartOut`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/quality/spc/characteristics/{characteristic_id}/readings` | Add Readings; params `characteristic_id:path`; `ReadingsIn` -> `object`; responses 201,422 | No exact/template path hit; helper/feature review needed | ABSENT |
| `POST /api/v1/quality/spc/readings/{subgroup_id}/exclude` | Exclude; params `subgroup_id:path`; `ExcludeIn` -> `object`; responses 200,422 | No exact/template path hit; helper/feature review needed | ABSENT |

**Batch accounting:** 80 operations: manufacturing 44 and quality 36, total 80.
**Review note:** exact caller references do not confirm role-level access, correct state transitions, or response parsing. OpenAPI still lacks security declarations. No write operations were called.

## Stage 7 — Endpoint mapping, batch 4: sales and customer portal (draft)

Generated from the live API OpenAPI GET and production frontend source. Caller references are literal or parameter-template hits. The portal API is assessed separately because backend routes are customer-principal routes and may be intended for a separate portal client.

| Method and backend path | Operation / params / body -> response | Frontend caller (file:line) | Bundled contract / compatibility |
|---|---|---|---|
| `GET /api/v1/portal/dispatches` | Shipments; params `limit:query, offset:query`; `—` -> `Page_Shipment_`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/portal/invoices` | Invoices; params `limit:query, offset:query`; `—` -> `Page_Bill_`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/portal/invoices/{invoice_id}/pdf` | Invoice Pdf; params `invoice_id:path`; `—` -> `—`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/portal/me` | Me; params `—`; `—` -> `Me`; responses 200 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/portal/schedules` | Schedules; params `include_delivered:query, limit:query, offset:query`; `—` -> `Page_ScheduleRow_`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/sales/challans` | List Challans; params `challan_type:query, customer_id:query, status:query, overdue:query, limit:query, offset:query`; `—` -> `Page_ChallanSummary_`; responses 200,422 | src/api/schema.d.ts:3562 | PRESENT; refs match |
| `POST /api/v1/sales/challans` | Issue Challan; params `—`; `ChallanIn` -> `ChallanOut`; responses 201,422 | src/api/schema.d.ts:3562 | PRESENT; refs match |
| `GET /api/v1/sales/challans/{challan_id}` | Get Challan; params `challan_id:path`; `—` -> `ChallanOut`; responses 200,422 | src/api/schema.d.ts:3580 | PRESENT; refs match |
| `POST /api/v1/sales/challans/{challan_id}/return` | Return Goods; params `challan_id:path`; `heyyerp_api__sales__challans__ReturnIn` -> `ChallanOut`; responses 200,422 | src/api/schema.d.ts:3597 | PRESENT; refs match |
| `GET /api/v1/sales/customers/{customer_id}/credit` | Customer Credit; params `customer_id:path`; `—` -> `CreditOut`; responses 200,422 | src/api/schema.d.ts:3138 | PRESENT; refs match |
| `GET /api/v1/sales/dispatches` | List Dispatches; params `so_id:query, status:query, limit:query, offset:query`; `—` -> `Page_DispatchSummary_`; responses 200,422 | src/api/schema.d.ts:3333, src/pages/Home.tsx:186 | PRESENT; refs match |
| `POST /api/v1/sales/dispatches` | Create Dispatch; params `—`; `DispatchIn` -> `DispatchOut`; responses 201,422 | src/api/schema.d.ts:3333, src/pages/Home.tsx:186 | PRESENT; refs match |
| `GET /api/v1/sales/dispatches/{dispatch_id}` | Get Dispatch; params `dispatch_id:path`; `—` -> `DispatchOut`; responses 200,422 | src/api/schema.d.ts:3374 | PRESENT; refs match |
| `POST /api/v1/sales/dispatches/{dispatch_id}/cancel` | Cancel Dispatch; params `dispatch_id:path`; `—` -> `DispatchOut`; responses 200,422 | src/api/schema.d.ts:3394 | PRESENT; refs match |
| `POST /api/v1/sales/dispatches/{dispatch_id}/dispatch` | Confirm Dispatch; params `dispatch_id:path`; `—` -> `DispatchOut`; responses 200,422 | src/api/schema.d.ts:3374 | PRESENT; refs match |
| `POST /api/v1/sales/dispatches/{dispatch_id}/invoice` | Invoice Dispatch; params `dispatch_id:path`; `—` -> `InvoiceOut`; responses 201,422 | src/api/schema.d.ts:3471 | PRESENT; refs match |
| `GET /api/v1/sales/dispatches/{dispatch_id}/packing-list` | Packing List; params `dispatch_id:path`; `—` -> `PackingList`; responses 200,422 | src/api/schema.d.ts:3431 | PRESENT; refs match |
| `GET /api/v1/sales/dispatches/{dispatch_id}/trace` | Trace Dispatch; params `dispatch_id:path`; `—` -> `object`; responses 200,422 | src/api/schema.d.ts:3451 | PRESENT; ref drift FE(— -> —), API(— -> object) |
| `POST /api/v1/sales/dispatches/plan` | Plan Dispatch; params `—`; `heyyerp_api__sales__dispatch__PlanIn` -> `heyyerp_api__sales__dispatch__PlanOut`; responses 200,422 | src/api/schema.d.ts:3333 | PRESENT; refs match |
| `GET /api/v1/sales/inter-unit-invoices` | List Invoices; params `status:query, limit:query, offset:query`; `—` -> `Page_InterUnitOut_`; responses 200,422 | src/api/schema.d.ts:3706 | PRESENT; refs match |
| `POST /api/v1/sales/inter-unit-invoices` | Raise Invoice; params `—`; `InterUnitIn` -> `InterUnitOut`; responses 201,422 | src/api/schema.d.ts:3706 | PRESENT; refs match |
| `GET /api/v1/sales/inter-unit-invoices/{invoice_id}` | Get Invoice; params `invoice_id:path`; `—` -> `InterUnitOut`; responses 200,422 | src/api/schema.d.ts:3744 | PRESENT; refs match |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/cancel` | Cancel Invoice; params `invoice_id:path`; `—` -> `InterUnitOut`; responses 200,422 | src/api/schema.d.ts:3761 | PRESENT; refs match |
| `GET /api/v1/sales/inter-unit-invoices/{invoice_id}/einvoice` | Get Inter Unit Einvoice; params `invoice_id:path`; `—` -> `EinvoiceOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb` | Raise Inter Unit Ewb; params `invoice_id:path`; `TransportIn` -> `EinvoiceOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb/cancel` | Cancel Inter Unit Ewb; params `invoice_id:path`; `heyyerp_api__gsp__api__CancelIn` -> `EinvoiceOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb/vehicle` | Change Inter Unit Vehicle; params `invoice_id:path`; `VehicleIn` -> `EinvoiceOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/gst-reference` | Record Gst Reference; params `invoice_id:path`; `GstIn` -> `InterUnitOut`; responses 200,422 | src/api/schema.d.ts:3778 | PRESENT; refs match |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/irn` | Raise Inter Unit Irn; params `invoice_id:path`; `—` -> `EinvoiceOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/irn/cancel` | Cancel Inter Unit Irn; params `invoice_id:path`; `heyyerp_api__gsp__api__CancelIn` -> `EinvoiceOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/sales/inter-unit-invoices/pending` | Pending Transfers; params `—`; `—` -> `array`; responses 200 | src/api/schema.d.ts:3724 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/sales/invoices` | List Invoices; params `customer_id:query, status:query, dispatch_id:query, limit:query, offset:query`; `—` -> `Page_InvoiceSummary_`; responses 200,422 | src/api/schema.d.ts:3488, src/pages/Home.tsx:191 | PRESENT; refs match |
| `GET /api/v1/sales/invoices/{invoice_id}` | Get Invoice; params `invoice_id:path`; `—` -> `InvoiceOut`; responses 200,422 | src/api/schema.d.ts:3505 | PRESENT; refs match |
| `POST /api/v1/sales/invoices/{invoice_id}/cancel` | Cancel Invoice; params `invoice_id:path`; `—` -> `InvoiceOut`; responses 200,422 | src/api/schema.d.ts:3522 | PRESENT; refs match |
| `GET /api/v1/sales/invoices/{invoice_id}/einvoice` | Get Einvoice; params `invoice_id:path`; `—` -> `EinvoiceOut`; responses 200,422 | src/api/schema.d.ts:5876 | PRESENT; refs match |
| `POST /api/v1/sales/invoices/{invoice_id}/ewb` | Raise Ewb; params `invoice_id:path`; `TransportIn` -> `EinvoiceOut`; responses 200,422 | src/api/schema.d.ts:5927 | PRESENT; refs match |
| `POST /api/v1/sales/invoices/{invoice_id}/ewb/cancel` | Cancel Ewb; params `invoice_id:path`; `heyyerp_api__gsp__api__CancelIn` -> `EinvoiceOut`; responses 200,422 | src/api/schema.d.ts:5964 | PRESENT; refs match |
| `POST /api/v1/sales/invoices/{invoice_id}/ewb/vehicle` | Change Vehicle; params `invoice_id:path`; `VehicleIn` -> `EinvoiceOut`; responses 200,422 | src/api/schema.d.ts:5944 | PRESENT; refs match |
| `POST /api/v1/sales/invoices/{invoice_id}/gst-reference` | Record Gst Reference; params `invoice_id:path`; `GstIn` -> `InvoiceOut`; responses 200,422 | src/api/schema.d.ts:3542 | PRESENT; refs match |
| `POST /api/v1/sales/invoices/{invoice_id}/irn` | Raise Irn; params `invoice_id:path`; `—` -> `EinvoiceOut`; responses 200,422 | src/api/schema.d.ts:5893 | PRESENT; refs match |
| `POST /api/v1/sales/invoices/{invoice_id}/irn/cancel` | Cancel Irn; params `invoice_id:path`; `heyyerp_api__gsp__api__CancelIn` -> `EinvoiceOut`; responses 200,422 | src/api/schema.d.ts:5910 | PRESENT; refs match |
| `GET /api/v1/sales/invoices/{invoice_id}/pdf` | Invoice Pdf; params `invoice_id:path`; `—` -> `—`; responses 200,422 | src/api/schema.d.ts:6107 | PRESENT; refs match |
| `POST /api/v1/sales/mailbox/check` | Check Now; params `—`; `—` -> `object`; responses 200 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/sales/mailbox/messages` | List Messages; params `limit:query, offset:query`; `—` -> `Page_MessageOut_`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `DELETE /api/v1/sales/mailbox/senders` | Remove Sender; params `address:query`; `—` -> `—`; responses 204,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/sales/mailbox/senders` | List Senders; params `—`; `—` -> `array`; responses 200 | No exact/template path hit; helper/feature review required | ABSENT |
| `PUT /api/v1/sales/mailbox/senders` | Set Sender; params `—`; `SenderIn` -> `SenderOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/sales/orders` | List Orders; params `customer_id:query, status:query, customer_po_no:query, limit:query, offset:query`; `—` -> `Page_SoSummary_`; responses 200,422 | src/api/schema.d.ts:3046, src/pages/Home.tsx:181 | PRESENT; refs match |
| `POST /api/v1/sales/orders` | Post Order; params `—`; `SoIn` -> `SoOut`; responses 201,422 | src/api/schema.d.ts:3046, src/pages/Home.tsx:181 | PRESENT; refs match |
| `GET /api/v1/sales/orders/{so_id}` | Get Order; params `so_id:path`; `—` -> `SoOut`; responses 200,422 | src/api/schema.d.ts:3064 | PRESENT; refs match |
| `POST /api/v1/sales/orders/{so_id}/cancel` | Cancel Order; params `so_id:path`; `—` -> `SoOut`; responses 200,422 | src/api/schema.d.ts:3081 | PRESENT; refs match |
| `POST /api/v1/sales/orders/{so_id}/close` | Close Order; params `so_id:path`; `—` -> `SoOut`; responses 200,422 | src/api/schema.d.ts:3098 | PRESENT; refs match |
| `PUT /api/v1/sales/orders/{so_id}/lines/{so_line_id}/schedule` | Set Schedule; params `so_id:path, so_line_id:path`; `ScheduleBody` -> `SoOut`; responses 200,422 | src/api/schema.d.ts:3118 | PRESENT; refs match |
| `GET /api/v1/sales/prices` | List Prices; params `customer_id:query, item_id:query, limit:query, offset:query`; `—` -> `Page_PriceOut_`; responses 200,422 | src/api/schema.d.ts:3011 | PRESENT; refs match |
| `POST /api/v1/sales/prices` | Add Price; params `—`; `heyyerp_api__sales__pricing__PriceIn` -> `PriceOut`; responses 201,422 | src/api/schema.d.ts:3011 | PRESENT; refs match |
| `GET /api/v1/sales/prices/effective` | Effective Price; params `customer_id:query, item_id:query, on:query`; `—` -> `PriceOut`; responses 200,422 | src/api/schema.d.ts:3029 | PRESENT; refs match |
| `GET /api/v1/sales/quotes` | List Quotes; params `customer_id:query, status:query, limit:query, offset:query`; `—` -> `Page_QuoteSummary_`; responses 200,422 | src/api/schema.d.ts:3155 | PRESENT; refs match |
| `POST /api/v1/sales/quotes` | Create Quote; params `—`; `heyyerp_api__sales__quotes__QuoteIn` -> `QuoteOut`; responses 201,422 | src/api/schema.d.ts:3155 | PRESENT; refs match |
| `GET /api/v1/sales/quotes/{quote_id}` | Get Quote; params `quote_id:path`; `—` -> `QuoteOut`; responses 200,422 | src/api/schema.d.ts:3173 | PRESENT; refs match |
| `POST /api/v1/sales/quotes/{quote_id}/accept` | Accept Quote; params `quote_id:path`; `—` -> `QuoteOut`; responses 200,422 | src/api/schema.d.ts:3207 | PRESENT; refs match |
| `POST /api/v1/sales/quotes/{quote_id}/convert` | Convert Quote; params `quote_id:path`; `ConvertIn` -> `SoOut`; responses 201,422 | src/api/schema.d.ts:3241 | PRESENT; refs match |
| `POST /api/v1/sales/quotes/{quote_id}/reject` | Reject Quote; params `quote_id:path`; `—` -> `QuoteOut`; responses 200,422 | src/api/schema.d.ts:3224 | PRESENT; refs match |
| `POST /api/v1/sales/quotes/{quote_id}/send` | Send Quote; params `quote_id:path`; `—` -> `QuoteOut`; responses 200,422 | src/api/schema.d.ts:3190 | PRESENT; refs match |
| `GET /api/v1/sales/schedule-imports` | List Imports; params `customer_id:query, status:query, limit:query, offset:query`; `—` -> `Page_ImportSummary_`; responses 200,422 | src/api/schema.d.ts:3261 | PRESENT; refs match |
| `POST /api/v1/sales/schedule-imports` | Upload; params `—`; `heyyerp_api__sales__imports__ImportIn` -> `ImportOut`; responses 201,422 | src/api/schema.d.ts:3261 | PRESENT; refs match |
| `GET /api/v1/sales/schedule-imports/{import_id}` | Get Import; params `import_id:path`; `—` -> `ImportOut`; responses 200,422 | src/api/schema.d.ts:3279 | PRESENT; refs match |
| `POST /api/v1/sales/schedule-imports/{import_id}/apply` | Apply Import; params `import_id:path`; `heyyerp_api__sales__imports__ApplyIn` -> `ImportOut`; responses 200,422 | src/api/schema.d.ts:3296 | PRESENT; ref drift FE(ApplyIn -> ImportOut), API(heyyerp_api__sales__imports__ApplyIn -> ImportOut) |
| `POST /api/v1/sales/schedule-imports/{import_id}/discard` | Discard Import; params `import_id:path`; `—` -> `ImportOut`; responses 200,422 | src/api/schema.d.ts:3316 | PRESENT; refs match |
| `GET /api/v1/sales/scrap-sales` | List Scrap Sales; params `status:query, limit:query, offset:query`; `—` -> `Page_ScrapOut_`; responses 200,422 | src/api/schema.d.ts:3617 | PRESENT; refs match |
| `POST /api/v1/sales/scrap-sales` | Draft Scrap Sale; params `—`; `ScrapIn` -> `ScrapOut`; responses 201,422 | src/api/schema.d.ts:3617 | PRESENT; refs match |
| `GET /api/v1/sales/scrap-sales/{scrap_id}` | Get Scrap Sale; params `scrap_id:path`; `—` -> `ScrapOut`; responses 200,422 | src/api/schema.d.ts:3635 | PRESENT; refs match |
| `POST /api/v1/sales/scrap-sales/{scrap_id}/cancel` | Cancel Scrap Sale; params `scrap_id:path`; `—` -> `ScrapOut`; responses 200,422 | src/api/schema.d.ts:3652 | PRESENT; refs match |
| `POST /api/v1/sales/scrap-sales/{scrap_id}/invoice` | Invoice Scrap Sale; params `scrap_id:path`; `—` -> `ScrapOut`; responses 200,422 | src/api/schema.d.ts:3669 | PRESENT; refs match |
| `POST /api/v1/sales/scrap-sales/{scrap_id}/submit` | Submit Scrap Sale; params `scrap_id:path`; `—` -> `ScrapOut`; responses 200,422 | src/api/schema.d.ts:3635 | PRESENT; refs match |

**Batch accounting:** 74 operations: sales 69 and portal 5, total 74.
**Compatibility notes:** ordinary sales invoicing already has IRN/EWB UI for `/sales/invoices/...`; this does not implement the new inter-unit invoice endpoints `/sales/inter-unit-invoices/...`. Customer portal endpoints remain unintegrated in this internal frontend source scan; confirmation is needed whether a separate portal frontend is the intended client. No write requests were made.

## Stage 8 — Endpoint mapping, batch 5: finance and GST (draft)

Generated from the live API OpenAPI GET and production frontend source. Finance operations include read and write routes; only contract/source metadata is inspected, no operation was executed.

| Method and backend path | Operation / params / body -> response | Frontend caller (file:line) | Bundled contract / compatibility |
|---|---|---|---|
| `GET /api/v1/finance/account-roles` | List Roles; params `unit_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:3851 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `PUT /api/v1/finance/account-roles` | Set Role; params `—`; `heyyerp_api__finance__accounts__RoleIn` -> `heyyerp_api__finance__accounts__RoleOut`; responses 200,422 | src/api/schema.d.ts:3851 | PRESENT; ref drift FE(RoleIn -> heyyerp_api__finance__accounts__RoleOut), API(heyyerp_api__finance__accounts__RoleIn -> heyyerp_api__finance__accounts__RoleOut) |
| `GET /api/v1/finance/accounts` | List Accounts; params `unit_id:query, account_type:query, active:query, limit:query, offset:query`; `—` -> `Page_AccountOut_`; responses 200,422 | src/api/schema.d.ts:3795 | PRESENT; refs match |
| `POST /api/v1/finance/accounts` | Create Account; params `—`; `AccountIn` -> `AccountOut`; responses 201,422 | src/api/schema.d.ts:3795 | PRESENT; refs match |
| `GET /api/v1/finance/accounts/{account_id}` | Get Account; params `account_id:path`; `—` -> `AccountOut`; responses 200,422 | src/api/schema.d.ts:3833 | PRESENT; refs match |
| `PATCH /api/v1/finance/accounts/{account_id}` | Update Account; params `account_id:path`; `AccountPatch` -> `AccountOut`; responses 200,422 | src/api/schema.d.ts:3833 | PRESENT; refs match |
| `GET /api/v1/finance/accounts/{account_id}/ledger` | Account Ledger; params `account_id:path, date_from:query, date_to:query`; `—` -> `heyyerp_api__finance__journals__Statement`; responses 200,422 | src/api/schema.d.ts:3970 | PRESENT; refs match |
| `POST /api/v1/finance/accounts/seed-default` | Seed Default; params `—`; `SeedIn` -> `array`; responses 200,422 | src/api/schema.d.ts:3795 | PRESENT; ref drift FE(SeedIn -> —), API(SeedIn -> array) |
| `GET /api/v1/finance/assets` | List Assets; params `unit_id:query, status:query, category:query, limit:query, offset:query`; `—` -> `Page_AssetOut_`; responses 200,422 | src/api/schema.d.ts:4539 | PRESENT; refs match |
| `POST /api/v1/finance/assets` | Register Asset; params `—`; `AssetIn` -> `AssetOut`; responses 201,422 | src/api/schema.d.ts:4539 | PRESENT; refs match |
| `GET /api/v1/finance/assets/{asset_id}` | Get Asset; params `asset_id:path`; `—` -> `AssetOut`; responses 200,422 | src/api/schema.d.ts:4557 | PRESENT; refs match |
| `PATCH /api/v1/finance/assets/{asset_id}` | Update Asset; params `asset_id:path`; `AssetPatch` -> `AssetOut`; responses 200,422 | src/api/schema.d.ts:4557 | PRESENT; refs match |
| `POST /api/v1/finance/assets/{asset_id}/dispose` | Dispose; params `asset_id:path`; `DisposeIn` -> `AssetOut`; responses 200,422 | src/api/schema.d.ts:4575 | PRESENT; refs match |
| `POST /api/v1/finance/assets/{asset_id}/sale-approval` | Request Sale Approval; params `asset_id:path`; `SaleIn` -> `AssetOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/finance/bills` | List Bills; params `vendor_id:query, status:query, unit_id:query, due_by:query, limit:query, offset:query`; `—` -> `Page_BillSummary_`; responses 200,422 | src/api/schema.d.ts:4041, src/pages/Home.tsx:196 | PRESENT; refs match |
| `POST /api/v1/finance/bills` | Enter Bill; params `—`; `BillIn` -> `BillOut`; responses 201,422 | src/api/schema.d.ts:4041, src/pages/Home.tsx:196 | PRESENT; refs match |
| `GET /api/v1/finance/bills/{bill_id}` | Get Bill; params `bill_id:path`; `—` -> `BillOut`; responses 200,422 | src/api/schema.d.ts:4059 | PRESENT; refs match |
| `POST /api/v1/finance/bills/{bill_id}/book` | Book Bill; params `bill_id:path`; `—` -> `BillOut`; responses 200,422 | src/api/schema.d.ts:4096 | PRESENT; refs match |
| `POST /api/v1/finance/bills/{bill_id}/cancel` | Cancel Bill; params `bill_id:path`; `—` -> `BillOut`; responses 200,422 | src/api/schema.d.ts:4116 | PRESENT; refs match |
| `POST /api/v1/finance/bills/{bill_id}/submit` | Submit Bill; params `bill_id:path`; `—` -> `BillOut`; responses 200,422 | src/api/schema.d.ts:4076 | PRESENT; refs match |
| `GET /api/v1/finance/consolidation` | Consolidation; params `date_from:query, date_to:query, unit_ids:query`; `—` -> `Consolidation`; responses 200,422 | src/api/schema.d.ts:4677 | PRESENT; refs match |
| `GET /api/v1/finance/costing/lots/{prod_lot_id}` | Lot Cost; params `prod_lot_id:path`; `—` -> `LotCost`; responses 200,422 | src/api/schema.d.ts:4522 | PRESENT; refs match |
| `PUT /api/v1/finance/costing/standard/{item_id}` | Set Standard; params `item_id:path`; `StandardIn` -> `StandardOut`; responses 200,422 | src/api/schema.d.ts:4505 | PRESENT; refs match |
| `GET /api/v1/finance/customers/{customer_id}/statement` | Customer Statement; params `customer_id:path, unit_id:query`; `—` -> `heyyerp_api__finance__receivables__Statement`; responses 200,422 | src/api/schema.d.ts:4407 | PRESENT; refs match |
| `GET /api/v1/finance/depreciation-runs` | List Runs; params `unit_id:query, books:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:4598 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/finance/depreciation-runs` | Create Run; params `—`; `heyyerp_api__finance__assets__RunIn` -> `RunOut`; responses 201,422 | src/api/schema.d.ts:4598 | PRESENT; refs match |
| `GET /api/v1/finance/depreciation-runs/{run_id}` | Get Run; params `run_id:path`; `—` -> `RunOut`; responses 200,422 | src/api/schema.d.ts:4619 | PRESENT; refs match |
| `POST /api/v1/finance/depreciation-runs/{run_id}/cancel` | Cancel Run; params `run_id:path`; `—` -> `RunOut`; responses 200,422 | src/api/schema.d.ts:4640 | PRESENT; refs match |
| `POST /api/v1/finance/depreciation-runs/{run_id}/post` | Post Run; params `run_id:path`; `—` -> `RunOut`; responses 200,422 | src/api/schema.d.ts:4619 | PRESENT; refs match |
| `GET /api/v1/finance/export/vouchers` | Vouchers; params `unit_id:query, date_from:query, date_to:query, format:query, party_ledgers:query`; `—` -> `—`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/finance/journals` | List Journals; params `unit_id:query, status:query, source_type:query, date_from:query, date_to:query, account_id:query, limit:query, offset:query`; `—` -> `Page_JournalSummary_`; responses 200,422 | src/api/schema.d.ts:3872 | PRESENT; refs match |
| `POST /api/v1/finance/journals` | Draft Journal; params `—`; `JournalIn` -> `JournalOut`; responses 201,422 | src/api/schema.d.ts:3872 | PRESENT; refs match |
| `DELETE /api/v1/finance/journals/{journal_id}` | Delete Draft; params `journal_id:path`; `—` -> `—`; responses 204,422 | src/api/schema.d.ts:3890 | PRESENT; refs match |
| `GET /api/v1/finance/journals/{journal_id}` | Get Journal; params `journal_id:path`; `—` -> `JournalOut`; responses 200,422 | src/api/schema.d.ts:3890 | PRESENT; refs match |
| `PUT /api/v1/finance/journals/{journal_id}` | Edit Draft; params `journal_id:path`; `JournalIn` -> `JournalOut`; responses 200,422 | src/api/schema.d.ts:3890 | PRESENT; refs match |
| `POST /api/v1/finance/journals/{journal_id}/post` | Post Journal; params `journal_id:path`; `—` -> `JournalOut`; responses 200,422 | src/api/schema.d.ts:3912 | PRESENT; refs match |
| `POST /api/v1/finance/journals/{journal_id}/reverse` | Reverse Journal; params `journal_id:path`; `ReverseIn` -> `JournalOut`; responses 201,422 | src/api/schema.d.ts:3929 | PRESENT; refs match |
| `GET /api/v1/finance/payment-proposals` | Proposals; params `unit_id:query, as_of:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:4136 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/finance/payment-runs` | Create Run; params `—`; `heyyerp_api__finance__payments__RunIn` -> `array`; responses 201,422 | src/api/schema.d.ts:4156 | PRESENT; ref drift FE(heyyerp_api__finance__payments__RunIn -> —), API(heyyerp_api__finance__payments__RunIn -> array) |
| `GET /api/v1/finance/payment-runs/{run_id}/bank-file` | Bank File; params `run_id:path`; `—` -> `—`; responses 200,422 | src/api/schema.d.ts:4254 | PRESENT; refs match |
| `GET /api/v1/finance/payments` | List Payments; params `unit_id:query, vendor_id:query, run_id:query, status:query, limit:query, offset:query`; `—` -> `Page_PaymentSummary_`; responses 200,422 | src/api/schema.d.ts:4176 | PRESENT; refs match |
| `POST /api/v1/finance/payments` | Create Single Payment; params `—`; `PaymentIn` -> `PaymentOut`; responses 201,422 | src/api/schema.d.ts:4176 | PRESENT; refs match |
| `GET /api/v1/finance/payments/{payment_id}` | Get Payment; params `payment_id:path`; `—` -> `PaymentOut`; responses 200,422 | src/api/schema.d.ts:4197 | PRESENT; refs match |
| `POST /api/v1/finance/payments/{payment_id}/cancel` | Cancel Payment; params `payment_id:path`; `—` -> `PaymentOut`; responses 200,422 | src/api/schema.d.ts:4217 | PRESENT; refs match |
| `POST /api/v1/finance/payments/{payment_id}/pay` | Pay Payment; params `payment_id:path`; `PayIn` -> `PaymentOut`; responses 200,422 | src/api/schema.d.ts:4197 | PRESENT; refs match |
| `GET /api/v1/finance/periods` | List Periods; params `unit_id:query, status:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:3987 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/finance/periods/close` | Close Period; params `—`; `MonthIn` -> `PeriodOut`; responses 200,422 | src/api/schema.d.ts:4004 | PRESENT; refs match |
| `POST /api/v1/finance/periods/reopen` | Reopen Period; params `—`; `MonthIn` -> `PeriodOut`; responses 200,422 | src/api/schema.d.ts:4021 | PRESENT; refs match |
| `GET /api/v1/finance/receipts` | List Receipts; params `unit_id:query, customer_id:query, status:query, unapplied:query, limit:query, offset:query`; `—` -> `Page_ReceiptSummary_`; responses 200,422 | src/api/schema.d.ts:4292, src/pages/Home.tsx:201 | PRESENT; refs match |
| `POST /api/v1/finance/receipts` | Enter Receipt; params `—`; `ReceiptIn` -> `ReceiptOut`; responses 201,422 | src/api/schema.d.ts:4292, src/pages/Home.tsx:201 | PRESENT; refs match |
| `GET /api/v1/finance/receipts/{payment_id}` | Get Receipt; params `payment_id:path`; `—` -> `ReceiptOut`; responses 200,422 | src/api/schema.d.ts:4310 | PRESENT; refs match |
| `POST /api/v1/finance/receipts/{payment_id}/apply` | Apply Receipt; params `payment_id:path`; `AllocateIn` -> `ReceiptOut`; responses 200,422 | src/api/schema.d.ts:4310 | PRESENT; refs match |
| `POST /api/v1/finance/receipts/{payment_id}/reverse` | Reverse Receipt; params `payment_id:path`; `ReverseReceiptIn` -> `ReceiptOut`; responses 200,422 | src/api/schema.d.ts:4330 | PRESENT; refs match |
| `GET /api/v1/finance/receivables/ageing` | Ageing; params `unit_id:query, as_of:query`; `—` -> `Ageing`; responses 200,422 | src/api/schema.d.ts:4367 | PRESENT; refs match |
| `GET /api/v1/finance/receivables/collections` | Collections; params `unit_id:query, as_of:query, customer_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:4387 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/finance/tds` | List Entries; params `unit_id:query, status:query, vendor_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:6124 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/finance/tds` | Deduct; params `—`; `DeductIn` -> `TdsOut`; responses 201,422 | src/api/schema.d.ts:6124 | PRESENT; refs match |
| `POST /api/v1/finance/tds/{entry_id}/cancel` | Cancel; params `entry_id:path`; `heyyerp_api__finance__tds__CancelIn` -> `TdsOut`; responses 200,422 | src/api/schema.d.ts:6142 | PRESENT; refs match |
| `POST /api/v1/finance/tds/deposit` | Deposit; params `—`; `DepositIn` -> `array`; responses 200,422 | src/api/schema.d.ts:6159 | PRESENT; ref drift FE(DepositIn -> —), API(DepositIn -> array) |
| `GET /api/v1/finance/tds/summary` | Summary; params `unit_id:query, month:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:6179 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/finance/tds/summary/prepare` | Prepare Return; params `unit_id:query, month:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:6199 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/finance/trial-balance` | Trial Balance; params `unit_id:query, date_from:query, date_to:query`; `—` -> `TrialBalance`; responses 200,422 | src/api/schema.d.ts:3949 | PRESENT; refs match |
| `GET /api/v1/finance/vendors/{vendor_id}/bank-account` | Get Bank Account; params `vendor_id:path`; `—` -> `BankOut`; responses 200,422 | src/api/schema.d.ts:4274 | PRESENT; refs match |
| `PUT /api/v1/finance/vendors/{vendor_id}/bank-account` | Set Bank Account; params `vendor_id:path`; `BankIn` -> `BankOut`; responses 200,422 | src/api/schema.d.ts:4274 | PRESENT; refs match |
| `POST /api/v1/gst/gstr2b/reconcile` | Reconcile; params `—`; `ReconcileIn` -> `heyyerp_api__finance__gst__ReturnOut`; responses 200,422 | src/api/schema.d.ts:4448 | PRESENT; ref drift FE(ReconcileIn -> ReturnOut), API(ReconcileIn -> heyyerp_api__finance__gst__ReturnOut) |
| `GET /api/v1/gst/returns` | List Returns; params `unit_id:query, return_type:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:4427 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/gst/returns` | Prepare; params `—`; `PrepareIn` -> `heyyerp_api__finance__gst__ReturnOut`; responses 200,422 | src/api/schema.d.ts:4427 | PRESENT; ref drift FE(PrepareIn -> ReturnOut), API(PrepareIn -> heyyerp_api__finance__gst__ReturnOut) |
| `GET /api/v1/gst/returns/{return_id}` | Get Return; params `return_id:path`; `—` -> `heyyerp_api__finance__gst__ReturnOut`; responses 200,422 | src/api/schema.d.ts:4468 | PRESENT; ref drift FE(— -> ReturnOut), API(— -> heyyerp_api__finance__gst__ReturnOut) |
| `POST /api/v1/gst/returns/{return_id}/file` | Mark Filed; params `return_id:path`; `FileIn` -> `heyyerp_api__finance__gst__ReturnOut`; responses 200,422 | src/api/schema.d.ts:4468 | PRESENT; ref drift FE(FileIn -> ReturnOut), API(FileIn -> heyyerp_api__finance__gst__ReturnOut) |

**Batch accounting:** 69 operations: finance 64 and GST 5, total 69.
**New-feature coverage:** voucher export and asset sale approval are backend operations absent from the bundled contract; existing finance source must be checked for any untyped or generic caller (the path scan column records evidence). Existing fixed-asset forms also need `proposed_sale_value` and approval-state display from shared response drift. No writes were performed.

## Stage 9 — Endpoint mapping, batch 6: HR, maintenance and Kaizen (draft)

Generated from the live API OpenAPI GET and production frontend source. The caller column identifies path references only; employee-specific permissions and ownership are not implied by a matching route.

| Method and backend path | Operation / params / body -> response | Frontend caller (file:line) | Bundled contract / compatibility |
|---|---|---|---|
| `GET /api/v1/hr/appraisals` | List Appraisals; params `fiscal_year:query, status:query, employee_id:query, limit:query, offset:query`; `—` -> `Page_AppraisalOut_`; responses 200,422 | src/api/schema.d.ts:5261 | PRESENT; refs match |
| `GET /api/v1/hr/appraisals/{appraisal_id}` | Get Appraisal; params `appraisal_id:path`; `—` -> `AppraisalOut`; responses 200,422 | src/api/schema.d.ts:5281 | PRESENT; refs match |
| `POST /api/v1/hr/appraisals/{appraisal_id}/hr-score` | Hr Score; params `appraisal_id:path`; `ReviewIn` -> `AppraisalOut`; responses 200,422 | src/api/schema.d.ts:5319 | PRESENT; refs match |
| `POST /api/v1/hr/appraisals/{appraisal_id}/manager` | Manager Review; params `appraisal_id:path`; `ReviewIn` -> `AppraisalOut`; responses 200,422 | src/api/schema.d.ts:5298 | PRESENT; refs match |
| `POST /api/v1/hr/appraisals/{appraisal_id}/reopen` | Reopen; params `appraisal_id:path`; `—` -> `AppraisalOut`; responses 200,422 | src/api/schema.d.ts:5339 | PRESENT; refs match |
| `POST /api/v1/hr/appraisals/{appraisal_id}/self` | Self Review; params `appraisal_id:path`; `ReviewIn` -> `AppraisalOut`; responses 200,422 | src/api/schema.d.ts:5281 | PRESENT; refs match |
| `POST /api/v1/hr/appraisals/open` | Open Cycle; params `—`; `OpenIn` -> `object`; responses 200,422 | src/api/schema.d.ts:5261 | PRESENT; ref drift FE(OpenIn -> —), API(OpenIn -> object) |
| `GET /api/v1/hr/attendance` | List Attendance; params `employee_id:query, unit_id:query, date_from:query, date_to:query, limit:query, offset:query`; `—` -> `Page_AttendanceOut_`; responses 200,422 | src/api/schema.d.ts:5203, src/modules/people-work-queues.tsx:239, src/pages/Home.tsx:206 | PRESENT; refs match |
| `POST /api/v1/hr/attendance` | Record; params `—`; `AttendanceIn` -> `AttendanceOut`; responses 201,422 | src/api/schema.d.ts:5203, src/modules/people-work-queues.tsx:239, src/pages/Home.tsx:206 | PRESENT; refs match |
| `POST /api/v1/hr/attendance/import` | Import Attendance; params `—`; `heyyerp_api__hr__attendance__ImportIn` -> `ImportResult`; responses 200,422 | src/api/schema.d.ts:5221, src/modules/people-work-queues.tsx:239 | PRESENT; refs match |
| `POST /api/v1/hr/attendance/punch-log` | Load Punch Log; params `—`; `PunchLogIn` -> `PunchResult`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/hr/attendance/summary` | Summary; params `unit_id:query, month:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5241, src/pages/Home.tsx:206 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/hr/employees` | List Employees; params `unit_id:query, department_id:query, manager_id:query, status:query, q:query, limit:query, offset:query`; `—` -> `Page_EmployeeOut_`; responses 200,422 | src/api/schema.d.ts:4923, src/modules/people.tsx:385 | PRESENT; refs match |
| `POST /api/v1/hr/employees` | Create Employee; params `—`; `EmployeeIn` -> `EmployeeOut`; responses 201,422 | src/api/schema.d.ts:4923, src/modules/people.tsx:385 | PRESENT; refs match |
| `GET /api/v1/hr/employees/{employee_id}` | Get Employee; params `employee_id:path`; `—` -> `EmployeeOut`; responses 200,422 | src/api/schema.d.ts:4941, src/modules/people.tsx:385 | PRESENT; refs match |
| `PATCH /api/v1/hr/employees/{employee_id}` | Update Employee; params `employee_id:path`; `EmployeePatch` -> `EmployeeOut`; responses 200,422 | src/api/schema.d.ts:4941, src/modules/people.tsx:385 | PRESENT; refs match |
| `POST /api/v1/hr/employees/{employee_id}/exit` | Exit Employee; params `employee_id:path`; `ExitIn` -> `EmployeeOut`; responses 200,422 | src/api/schema.d.ts:4959 | PRESENT; refs match |
| `POST /api/v1/hr/employees/{employee_id}/reinstate` | Reinstate Employee; params `employee_id:path`; `—` -> `EmployeeOut`; responses 200,422 | src/api/schema.d.ts:4976 | PRESENT; refs match |
| `GET /api/v1/hr/employees/{employee_id}/team` | Team; params `employee_id:path`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5010 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/hr/holidays` | List Holidays; params `year:query, unit_id:query, active:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5569 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/hr/holidays` | Add Holiday; params `—`; `HolidayIn` -> `HolidayOut`; responses 201,422 | src/api/schema.d.ts:5569 | PRESENT; refs match |
| `PATCH /api/v1/hr/holidays/{holiday_id}` | Change Holiday; params `holiday_id:path`; `HolidayPatch` -> `HolidayOut`; responses 200,422 | src/api/schema.d.ts:5610 | PRESENT; refs match |
| `POST /api/v1/hr/holidays/bulk` | Add Holidays; params `—`; `HolidayBulk` -> `array`; responses 200,422 | src/api/schema.d.ts:5590 | PRESENT; ref drift FE(HolidayBulk -> —), API(HolidayBulk -> array) |
| `GET /api/v1/hr/leave-balances` | Balances; params `employee_id:query, year:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5143 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/hr/leave-balances/adjust` | Adjust; params `—`; `AdjustIn` -> `BalanceOut`; responses 200,422 | src/api/schema.d.ts:5163 | PRESENT; refs match |
| `GET /api/v1/hr/leave-calendar` | Calendar; params `date_from:query, date_to:query, unit_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5183 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/hr/leave-types` | List Leave Types; params `—`; `—` -> `array`; responses 200 | src/api/schema.d.ts:5030 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/hr/leave-types` | Create Leave Type; params `—`; `LeaveTypeIn` -> `LeaveTypeOut`; responses 201,422 | src/api/schema.d.ts:5030 | PRESENT; refs match |
| `PATCH /api/v1/hr/leave-types/{leave_type_id}` | Update Leave Type; params `leave_type_id:path`; `LeaveTypePatch` -> `LeaveTypeOut`; responses 200,422 | src/api/schema.d.ts:5048 | PRESENT; refs match |
| `POST /api/v1/hr/leave-types/seed-default` | Seed Leave Types; params `—`; `—` -> `array`; responses 200 | src/api/schema.d.ts:5065 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/hr/leaves` | List Leaves; params `employee_id:query, status:query, date_from:query, date_to:query, limit:query, offset:query`; `—` -> `Page_LeaveOut_`; responses 200,422 | src/api/schema.d.ts:5085 | PRESENT; refs match |
| `POST /api/v1/hr/leaves` | Apply; params `—`; `LeaveIn` -> `LeaveOut`; responses 201,422 | src/api/schema.d.ts:5085 | PRESENT; refs match |
| `GET /api/v1/hr/leaves/{request_id}` | Get Leave; params `request_id:path`; `—` -> `LeaveOut`; responses 200,422 | src/api/schema.d.ts:5106 | PRESENT; refs match |
| `POST /api/v1/hr/leaves/{request_id}/cancel` | Cancel; params `request_id:path`; `—` -> `LeaveOut`; responses 200,422 | src/api/schema.d.ts:5106 | PRESENT; refs match |
| `GET /api/v1/hr/me` | Me; params `—`; `—` -> `EmployeeOut`; responses 200 | src/api/schema.d.ts:4993, src/modules/approvals.tsx:290, src/modules/people.tsx:188 | PRESENT; refs match |
| `GET /api/v1/hr/shifts` | List Shifts; params `unit_id:query, active:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5627 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/hr/shifts` | Add Shift; params `—`; `heyyerp_api__hr__calendar__ShiftIn` -> `heyyerp_api__hr__calendar__ShiftOut`; responses 201,422 | src/api/schema.d.ts:5627 | PRESENT; refs match |
| `PATCH /api/v1/hr/shifts/{shift_id}` | Change Shift; params `shift_id:path`; `ShiftPatch` -> `heyyerp_api__hr__calendar__ShiftOut`; responses 200,422 | src/api/schema.d.ts:5645 | PRESENT; refs match |
| `GET /api/v1/kaizen` | List Kaizen; params `unit_id:query, department_id:query, category:query, status:query, mine:query, q:query, limit:query, offset:query`; `—` -> `Page_KaizenOut_`; responses 200,422 | src/api/schema.d.ts:5396, src/modules/people-work-queues.tsx:186 | PRESENT; refs match |
| `POST /api/v1/kaizen` | Submit; params `—`; `KaizenIn` -> `KaizenOut`; responses 201,422 | src/api/schema.d.ts:5396, src/modules/people-work-queues.tsx:186 | PRESENT; refs match |
| `GET /api/v1/kaizen/{kaizen_id}` | Get Kaizen; params `kaizen_id:path`; `—` -> `KaizenOut`; responses 200,422 | src/api/schema.d.ts:5414 | PRESENT; refs match |
| `PATCH /api/v1/kaizen/{kaizen_id}` | Correct; params `kaizen_id:path`; `KaizenPatch` -> `KaizenOut`; responses 200,422 | src/api/schema.d.ts:5414 | PRESENT; refs match |
| `POST /api/v1/kaizen/{kaizen_id}/cancel` | Cancel; params `kaizen_id:path`; `—` -> `KaizenOut`; responses 200,422 | src/api/schema.d.ts:5432 | PRESENT; refs match |
| `POST /api/v1/kaizen/{kaizen_id}/evaluate` | Evaluate; params `kaizen_id:path`; `EvaluateIn` -> `KaizenOut`; responses 200,422 | src/api/schema.d.ts:5470 | PRESENT; refs match |
| `POST /api/v1/kaizen/{kaizen_id}/implemented` | Implemented; params `kaizen_id:path`; `ImplementedIn` -> `KaizenOut`; responses 200,422 | src/api/schema.d.ts:5490 | PRESENT; refs match |
| `POST /api/v1/kaizen/{kaizen_id}/resubmit` | Resubmit; params `kaizen_id:path`; `KaizenPatch` -> `KaizenOut`; responses 200,422 | src/api/schema.d.ts:5449 | PRESENT; refs match |
| `POST /api/v1/kaizen/{kaizen_id}/reward-paid` | Reward Paid; params `kaizen_id:path`; `PaidIn` -> `KaizenOut`; responses 200,422 | src/api/schema.d.ts:5528 | PRESENT; refs match |
| `GET /api/v1/kaizen/{kaizen_id}/savings` | Savings; params `kaizen_id:path`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5507 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/kaizen/{kaizen_id}/savings` | Record Saving; params `kaizen_id:path`; `SavingIn` -> `array`; responses 200,422 | src/api/schema.d.ts:5507 | PRESENT; ref drift FE(SavingIn -> —), API(SavingIn -> array) |
| `GET /api/v1/kaizen/summary/year` | Summary; params `year:query, unit_id:query`; `—` -> `Summary`; responses 200,422 | src/api/schema.d.ts:5548, src/modules/people-work-queues.tsx:186 | PRESENT; refs match |
| `GET /api/v1/maintenance/breakdowns` | List Breakdowns; params `unit_id:query, machine_id:query, status:query, limit:query, offset:query`; `—` -> `Page_BreakdownSummary_`; responses 200,422 | src/api/schema.d.ts:4827, src/pages/Home.tsx:216 | PRESENT; refs match |
| `POST /api/v1/maintenance/breakdowns` | Report Breakdown; params `—`; `BreakdownIn` -> `BreakdownOut`; responses 201,422 | src/api/schema.d.ts:4827, src/pages/Home.tsx:216 | PRESENT; refs match |
| `GET /api/v1/maintenance/breakdowns/{breakdown_id}` | Get Breakdown; params `breakdown_id:path`; `—` -> `BreakdownOut`; responses 200,422 | src/api/schema.d.ts:4845 | PRESENT; refs match |
| `POST /api/v1/maintenance/breakdowns/{breakdown_id}/close` | Close Breakdown; params `breakdown_id:path`; `CloseIn` -> `BreakdownOut`; responses 200,422 | src/api/schema.d.ts:4865 | PRESENT; refs match |
| `POST /api/v1/maintenance/breakdowns/{breakdown_id}/spares` | Use Spares; params `breakdown_id:path`; `SparesIn` -> `BreakdownOut`; responses 200,422 | src/api/schema.d.ts:4845 | PRESENT; refs match |
| `GET /api/v1/maintenance/moulds-over-limit` | Over Limit; params `unit_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:4807 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/maintenance/moulds/{mould_id}/life` | Get Life; params `mould_id:path`; `—` -> `MouldLife`; responses 200,422 | src/api/schema.d.ts:4790 | PRESENT; refs match |
| `POST /api/v1/maintenance/moulds/{mould_id}/shots` | Add Shots; params `mould_id:path`; `ShotsIn` -> `MouldLife`; responses 200,422 | src/api/schema.d.ts:4770 | PRESENT; refs match |
| `GET /api/v1/maintenance/pm-plans` | List Plans; params `unit_id:query, status:query, machine_id:query, mould_id:query, active:query, limit:query, offset:query`; `—` -> `heyyerp_api__masters__common__Page_PlanOut___2`; responses 200,422 | src/api/schema.d.ts:4694, src/pages/Home.tsx:211 | PRESENT; refs match |
| `POST /api/v1/maintenance/pm-plans` | Create Plan; params `—`; `heyyerp_api__maintenance__pm__PlanIn` -> `heyyerp_api__maintenance__pm__PlanOut`; responses 201,422 | src/api/schema.d.ts:4694, src/pages/Home.tsx:211 | PRESENT; refs match |
| `GET /api/v1/maintenance/pm-plans/{plan_id}` | Get Plan; params `plan_id:path`; `—` -> `heyyerp_api__maintenance__pm__PlanOut`; responses 200,422 | src/api/schema.d.ts:4715 | PRESENT; refs match |
| `PATCH /api/v1/maintenance/pm-plans/{plan_id}` | Update Plan; params `plan_id:path`; `PlanPatch` -> `heyyerp_api__maintenance__pm__PlanOut`; responses 200,422 | src/api/schema.d.ts:4715 | PRESENT; refs match |
| `POST /api/v1/maintenance/pm-plans/{plan_id}/done` | Done; params `plan_id:path`; `DoneIn` -> `heyyerp_api__maintenance__pm__PlanOut`; responses 200,422 | src/api/schema.d.ts:4733 | PRESENT; refs match |
| `GET /api/v1/maintenance/pm-plans/{plan_id}/history` | History; params `plan_id:path`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:4753 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/maintenance/reliability` | Reliability; params `unit_id:query, date_from:query, date_to:query`; `—` -> `Reliability`; responses 200,422 | src/api/schema.d.ts:4899, src/modules/people-work-queues.tsx:127, src/pages/Home.tsx:221 | PRESENT; refs match |

**Batch accounting:** 65 operations: HR 38, maintenance 15, Kaizen 12, total 65.
**New-feature coverage note:** attendance punch-log support is added by the backend. The table shows whether a frontend source path exists; if absent, confirm whether the API is intended for a dedicated terminal integration or the HR UI. No punch or other business writes were issued.

## Stage 10 — Endpoint mapping, batch 7: identity, shared catalogs and supporting APIs (draft)

Generated from the live API OpenAPI GET and production frontend source. This final route-family batch is necessary to reconcile the complete 487-operation count. Public/auth-adjacent and health endpoints are not treated as ordinary signed-in ERP page features.

| Method and backend path | Operation / params / body -> response | Frontend caller (file:line) | Bundled contract / compatibility |
|---|---|---|---|
| `POST /api/v1/ai/ask` | Ask; params `—`; `AskIn` -> `AskOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `POST /api/v1/ai/extract` | Extract; params `—`; `ExtractIn` -> `ExtractOut`; responses 200,422 | No exact/template path hit; helper/feature review required | ABSENT |
| `GET /api/v1/attachments` | List Files; params `entity_type:query, entity_id:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5662 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/attachments` | Upload; params `—`; `AttachmentIn` -> `AttachmentOut`; responses 201,422 | src/api/schema.d.ts:5662 | PRESENT; refs match |
| `GET /api/v1/attachments/{attachment_id}/content` | Download; params `attachment_id:path`; `—` -> `—`; responses 200,422 | src/api/schema.d.ts:5680 | PRESENT; refs match |
| `POST /api/v1/attachments/{attachment_id}/remove` | Remove; params `attachment_id:path`; `—` -> `AttachmentOut`; responses 200,422 | src/api/schema.d.ts:5697 | PRESENT; refs match |
| `GET /api/v1/health/live` | Liveness; params `—`; `—` -> `HealthResponse`; responses 200 | src/api/schema.d.ts:7 | PRESENT; refs match |
| `GET /api/v1/health/ready` | Readiness; params `—`; `—` -> `ReadinessResponse`; responses 200 | src/api/schema.d.ts:24 | PRESENT; refs match |
| `GET /api/v1/me` | Me; params `—`; `—` -> `MeResponse`; responses 200 | src/api/schema.d.ts:41, src/app/AccessGate.tsx:86, src/app/session.tsx:18, src/auth/AuthPages.tsx:86 | PRESENT; refs match |
| `GET /api/v1/notifications` | Mine; params `unread:query, limit:query`; `—` -> `array`; responses 200,422 | src/api/schema.d.ts:5751, src/app/AppShell.tsx:25, src/pages/Notifications.tsx:48 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `POST /api/v1/notifications/{notification_id}/read` | Read One; params `notification_id:path`; `—` -> `NotificationOut`; responses 200,422 | src/api/schema.d.ts:5802, src/pages/Notifications.tsx:58 | PRESENT; refs match |
| `GET /api/v1/notifications/count` | Unread Count; params `—`; `—` -> `UnreadOut`; responses 200 | src/api/schema.d.ts:5768, src/app/AppShell.tsx:25, src/pages/Notifications.tsx:53 | PRESENT; refs match |
| `POST /api/v1/notifications/read-all` | Read All; params `—`; `—` -> `UnreadOut`; responses 200 | src/api/schema.d.ts:5785, src/pages/Notifications.tsx:62 | PRESENT; refs match |
| `GET /api/v1/org/departments` | List Departments; params `active:query, unit_id:query, limit:query, offset:query`; `—` -> `Page_DepartmentOut_`; responses 200,422 | src/api/schema.d.ts:97 | PRESENT; refs match |
| `POST /api/v1/org/departments` | Create Department; params `—`; `DepartmentIn` -> `DepartmentOut`; responses 201,422 | src/api/schema.d.ts:97 | PRESENT; refs match |
| `GET /api/v1/org/departments/{department_id}` | Get Department; params `department_id:path`; `—` -> `DepartmentOut`; responses 200,422 | src/api/schema.d.ts:115 | PRESENT; refs match |
| `PATCH /api/v1/org/departments/{department_id}` | Update Department; params `department_id:path`; `DepartmentPatch` -> `DepartmentOut`; responses 200,422 | src/api/schema.d.ts:115 | PRESENT; refs match |
| `GET /api/v1/org/stores` | List Stores; params `active:query, unit_id:query, store_type:query, limit:query, offset:query`; `—` -> `Page_StoreOut_`; responses 200,422 | src/api/schema.d.ts:133 | PRESENT; refs match |
| `POST /api/v1/org/stores` | Create Store; params `—`; `StoreIn` -> `StoreOut`; responses 201,422 | src/api/schema.d.ts:133 | PRESENT; refs match |
| `GET /api/v1/org/stores/{store_id}` | Get Store; params `store_id:path`; `—` -> `StoreOut`; responses 200,422 | src/api/schema.d.ts:151 | PRESENT; refs match |
| `PATCH /api/v1/org/stores/{store_id}` | Update Store; params `store_id:path`; `StorePatch` -> `StoreOut`; responses 200,422 | src/api/schema.d.ts:151 | PRESENT; refs match |
| `GET /api/v1/org/units` | List Units; params `active:query, limit:query, offset:query`; `—` -> `Page_UnitOut_`; responses 200,422 | src/api/schema.d.ts:61, src/app/session.tsx:74 | PRESENT; refs match |
| `POST /api/v1/org/units` | Create Unit; params `—`; `UnitIn` -> `UnitOut`; responses 201,422 | src/api/schema.d.ts:61, src/app/session.tsx:74 | PRESENT; refs match |
| `GET /api/v1/org/units/{unit_id}` | Get Unit; params `unit_id:path`; `—` -> `UnitOut`; responses 200,422 | src/api/schema.d.ts:79 | PRESENT; refs match |
| `PATCH /api/v1/org/units/{unit_id}` | Update Unit; params `unit_id:path`; `UnitPatch` -> `UnitOut`; responses 200,422 | src/api/schema.d.ts:79 | PRESENT; refs match |
| `PUT /api/v1/org/units/{unit_id}/address` | Set Unit Address; params `unit_id:path`; `AddressIn` -> `AddressOut`; responses 200,422 | src/api/schema.d.ts:5981 | PRESENT; refs match |
| `GET /api/v1/org/units/{unit_id}/print-profile` | Get Profile; params `unit_id:path`; `—` -> `ProfileOut`; responses 200,422 | src/api/schema.d.ts:6089 | PRESENT; refs match |
| `PUT /api/v1/org/units/{unit_id}/print-profile` | Set Profile; params `unit_id:path`; `ProfileIn` -> `ProfileOut`; responses 200,422 | src/api/schema.d.ts:6089 | PRESENT; refs match |
| `GET /api/v1/parties/customers` | List Customers; params `active:query, q:query, limit:query, offset:query`; `—` -> `Page_CustomerOut_`; responses 200,422 | src/api/schema.d.ts:291 | PRESENT; refs match |
| `POST /api/v1/parties/customers` | Create Customer; params `—`; `CustomerIn` -> `CustomerOut`; responses 201,422 | src/api/schema.d.ts:291 | PRESENT; refs match |
| `GET /api/v1/parties/customers/{customer_id}` | Get Customer; params `customer_id:path`; `—` -> `CustomerOut`; responses 200,422 | src/api/schema.d.ts:309 | PRESENT; refs match |
| `PATCH /api/v1/parties/customers/{customer_id}` | Update Customer; params `customer_id:path`; `CustomerPatch` -> `CustomerOut`; responses 200,422 | src/api/schema.d.ts:309 | PRESENT; refs match |
| `PUT /api/v1/parties/customers/{customer_id}/address` | Set Customer Address; params `customer_id:path`; `AddressIn` -> `AddressOut`; responses 200,422 | src/api/schema.d.ts:5998 | PRESENT; refs match |
| `GET /api/v1/parties/vendors` | List Vendors; params `vendor_status:query, q:query, limit:query, offset:query`; `—` -> `Page_VendorOut_`; responses 200,422 | src/api/schema.d.ts:327 | PRESENT; refs match |
| `POST /api/v1/parties/vendors` | Create Vendor; params `—`; `VendorIn` -> `VendorOut`; responses 201,422 | src/api/schema.d.ts:327 | PRESENT; refs match |
| `GET /api/v1/parties/vendors/{vendor_id}` | Get Vendor; params `vendor_id:path`; `—` -> `VendorOut`; responses 200,422 | src/api/schema.d.ts:345 | PRESENT; refs match |
| `PATCH /api/v1/parties/vendors/{vendor_id}` | Update Vendor; params `vendor_id:path`; `VendorPatch` -> `VendorOut`; responses 200,422 | src/api/schema.d.ts:345 | PRESENT; refs match |
| `POST /api/v1/parties/vendors/{vendor_id}/deactivate` | Deactivate Vendor; params `vendor_id:path`; `—` -> `VendorOut`; responses 200,422 | src/api/schema.d.ts:363 | PRESENT; refs match |
| `GET /api/v1/public/approval-links/{token}` | Look; params `token:path`; `—` -> `LinkOut`; responses 200,422 | src/api/schema.d.ts:6055, src/modules/approvals.tsx:473 | PRESENT; refs match |
| `POST /api/v1/public/approval-links/{token}/decide` | Decide; params `token:path`; `heyyerp_api__workflow__links_api__DecisionIn` -> `DecisionOut`; responses 200,422 | src/api/schema.d.ts:6072, src/modules/approvals.tsx:477 | PRESENT; ref drift FE(DecisionIn -> DecisionOut), API(heyyerp_api__workflow__links_api__DecisionIn -> DecisionOut) |
| `GET /api/v1/ref/item-categories` | List Categories; params `limit:query, offset:query`; `—` -> `Page_CategoryOut_`; responses 200,422 | src/api/schema.d.ts:239 | PRESENT; refs match |
| `POST /api/v1/ref/item-categories` | Create Category; params `—`; `CategoryIn` -> `CategoryOut`; responses 201,422 | src/api/schema.d.ts:239 | PRESENT; refs match |
| `PATCH /api/v1/ref/item-categories/{category_id}` | Update Category; params `category_id:path`; `CategoryPatch` -> `CategoryOut`; responses 200,422 | src/api/schema.d.ts:257 | PRESENT; refs match |
| `GET /api/v1/ref/payment-terms` | List Payment Terms; params `limit:query, offset:query`; `—` -> `Page_PaymentTermOut_`; responses 200,422 | src/api/schema.d.ts:169 | PRESENT; refs match |
| `POST /api/v1/ref/payment-terms` | Create Payment Term; params `—`; `PaymentTermIn` -> `PaymentTermOut`; responses 201,422 | src/api/schema.d.ts:169 | PRESENT; refs match |
| `PATCH /api/v1/ref/payment-terms/{term_id}` | Update Payment Term; params `term_id:path`; `PaymentTermPatch` -> `PaymentTermOut`; responses 200,422 | src/api/schema.d.ts:187 | PRESENT; refs match |
| `GET /api/v1/ref/tax-codes` | List Tax Codes; params `active:query, limit:query, offset:query`; `—` -> `Page_TaxCodeOut_`; responses 200,422 | src/api/schema.d.ts:204 | PRESENT; refs match |
| `POST /api/v1/ref/tax-codes` | Create Tax Code; params `—`; `TaxCodeIn` -> `TaxCodeOut`; responses 201,422 | src/api/schema.d.ts:204 | PRESENT; refs match |
| `PATCH /api/v1/ref/tax-codes/{tax_code_id}` | Update Tax Code; params `tax_code_id:path`; `TaxCodePatch` -> `TaxCodeOut`; responses 200,422 | src/api/schema.d.ts:222 | PRESENT; refs match |
| `GET /api/v1/ref/uom` | List Uom; params `—`; `—` -> `array`; responses 200 | src/api/schema.d.ts:274 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/reports` | Catalog; params `—`; `—` -> `array`; responses 200 | src/api/schema.d.ts:5714, src/modules/admin.tsx:523 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/reports/{key}` | Run; params `key:path, format:query, limit:query`; `—` -> `—`; responses 200,422 | src/api/schema.d.ts:5734 | PRESENT; refs match |
| `GET /api/v1/settings` | List Rules; params `—`; `—` -> `array`; responses 200 | src/api/schema.d.ts:649, src/modules/admin.tsx:383, src/modules/approvals.tsx:303 | PRESENT; ref drift FE(— -> —), API(— -> array) |
| `GET /api/v1/settings/{key}` | Get Rule; params `key:path`; `—` -> `heyyerp_api__business_rules__api__RuleOut`; responses 200,422 | src/api/schema.d.ts:666, src/modules/approvals.tsx:303 | PRESENT; refs match |

**Batch accounting:** 54 operations: attachments 4, AI 2, health 2, `/me` 1, notifications 4, org 15, parties 10, public 2, reference data 10, reports 2, settings 2; total 54.
**Access/usage note:** `/me` and active-unit/catalog integrations provide shared session context; live business/user payloads remain unverified because this audit did not use or retrieve browser credentials. `POST /ai/*` and other write-capable APIs were not invoked. Exact runtime permission behavior is not inferred from contract references.


## Stage 11 — BRD role, module and frontend route inventory

### BRD role taxonomy and hierarchy

The BRD defines **12 system roles** in Section 3, pages 4–7. It does not define Manager, Team Lead, Supervisor, or Department Head as separate role codes. `DEPT_HEAD` is an approval-step resolver/level, not a named ERP role in the BRD role table. Purchase Manager, Production Manager, HR Manager, Finance Controller, Quality Head, Stores In-charge, Maintenance Engineer, Managing Director, Plant Head and Shop-floor Operator are job/position labels attached to codes; ADMIN is System admin. The hierarchy step `DEPT_HEAD` is used by approval rules and requires a mapping from a department head position/role to an actual account. That mapping cannot be established from this BRD alone.

Responsibilities/action grants are in the BRD permission table: ADMIN manages users/rules/settings; MD and Plant Head have broad oversight; PURCHASE raises indents/POs, onboards vendors and cash purchases; STORES receives GRNs, issues/transfers/counts stock and raises challans; QA approves quality gates and NCRs; PROD plans/enters/moves production and issues stock; SALES handles orders, quotes, dispatch, challans and scrap; ACCOUNTS handles assets/vouchers/bills/payments/GST; HR handles employees/payroll; MAINT handles PM and breakdowns; all roles submit Kaizen and apply leave. AI is granted to Plant Head, Purchase, Production, Sales and Accounts in the BRD. The BRD’s standard permission table is not a full field-level/module ACL specification; some system module names and P2/P4 permissions are implementation additions.

### Role-by-role expected/current implementation summary

| Role | BRD module expectation and main actions | Backend catalog (`rbac/catalog.py`) | Frontend support / verification |
|---|---|---|---|
| ADMIN | All modules; administer users, approval rules and settings; reset/deactivate accounts. | All modules and permissions (`:67`); only role allowed `admin` and `approval.override` (`:62-63`). | Dashboard, admin routes and permission-aware controls exist. Custom role editor, invitation/shop-floor/reset, terminal and portal-user screens are absent in scanned UI. Mock fixture only; real account/login unverified. |
| MD | All modules/permissions except admin-setting changes per BRD; broad command center and approval oversight. | All modules; excludes `admin` and `approval.override` (`:68-71`). | Dashboard, approvals and broad navigation are grant-driven; Company settings is read-only through missing `admin` permission while module access remains. Mock fixture only. |
| PLANT_HEAD | All except integrations/go-live/benchmark; approvals, production, stores, finance and plant oversight; `approval.view_all`. | 16 modules incl. `admin`, `ai`, all business modules and reports; selected permissions (`:72-81`). | Broad role dashboard and module navigation. Admin settings route is viewable under module grant, admin-only edits hidden/gated. Approval All is gated by `approval.view_all`. Account-specific grants/plant scope unverified. |
| PURCHASE | Procurement, inventory, routes, reports, Kaizen, AI; indent/PO/vendor/cash purchase. | home, approvals, ai, procurement, inventory, routes, reports, kaizen; permissions include `indent.raise`, `po.create`, `vendor.manage`, `cash.purchase`, `item.manage` (`:83-90`). | Core procurement/inventory/routes and AI-compatible navigation exist; new cash purchase, late supplies, vendor rating/MRP features require per-operation UI coverage review. Mock only. |
| STORES | Procurement, inventory, routes, reports, Kaizen; GRN, issue/transfer/count, cash purchase and challan. | home, approvals, procurement, inventory, routes, reports, kaizen; corresponding permissions incl. `grn.post`, issue/transfer/count, challan, cash purchase (`:90-96`). | Core stock, GRN, counts, transfer and route links exist. Label scan and new purchase-return UI not found in coverage scan. Mock only. |
| QA | Quality, routes, inventory, manufacturing, procurement, reports; QA approval and NCR. | home, approvals, quality, routes, inventory, manufacturing, procurement, reports, kaizen; grants QA/NCR plus master-data grants (`:97-103`). | Quality queue, inspections, holds, NCR, plans/instruments exist; new PPAP/SPC API family is absent from bundled contract/caller scan. Mock only. |
| PROD | Routes, manufacturing, inventory, quality, maintenance, reports, AI; plan/entry/route movement/issue. | home, approvals, ai, routes, manufacturing, inventory, quality, maintenance, kaizen, reports; matching production and limited stock/maintenance grants (`:104-111`). | Work orders, lots, batches, compounds, machines, moulds, shift entries and reports exist. New voice entry/MRP endpoints not all represented. Mock only. |
| SALES | Sales, inventory, reports, AI; orders, quotes, dispatch, challans, scrap. | home, approvals, ai, sales, inventory, reports, kaizen; sales/challan/scrap grants (`:112-117`). | Sales orders, schedules, quotes, dispatch, invoice, challan, scrap and inter-unit pages exist. New mailbox and inter-unit e-invoice/EWB paths lack corresponding caller matches. Mock only. |
| ACCOUNTS | Finance, GST, procurement, sales, inventory, maintenance, reports, AI; bills/vouchers/payments/assets/GST. | home, approvals, ai, finance, gst, procurement, sales, inventory, maintenance, reports, kaizen; finance/GST/asset grants (`:118-124`). | Core finance/GST screens exist; voucher export and sale-approval workflow are not in bundled contract/caller match. Mock only. |
| HR | HR, Kaizen, reports; employee/recruitment/payroll and appraisal/leave. | home, approvals, hr, kaizen, reports; `hr.manage`, payroll, Kaizen and leave grants (`:125-129`). | Employees, attendance, leave, appraisal, calendar and Kaizen screens exist. New attendance punch-log is not represented in FE contract/caller scan. Mock only. |
| MAINT | Maintenance, inventory, routes; PM and breakdown closure. | home, approvals, maintenance, inventory, routes, kaizen; maintenance/breakdown, indent and leave grants (`:130-134`). | PM, breakdowns, moulds and reliability pages exist. IoT is out of BRD scope; role fixture only. |
| OPERATOR | Routes/production routes, manufacturing and Kaizen; production entry/route movement; may report breakdown; leave per BRD common rule. | routes, manufacturing, kaizen; grants entry/move/Kaizen/breakdown/leave (`:135-141`). | Operator route landing and hidden Approvals are implemented in source/test fixtures; board page exists. BRD says only Operator lacks shared Home and Approvals. Board assignment ownership is not returned by current WIP API; dashboard is not proof of personal assignment. Mock only. |

**Account verification:** the frontend has 12 role fixtures in `src/test/role-fixtures.ts`; these are synthetic sessions, not login accounts. No actual role account was authenticated during this audit. Therefore the login-account count, account-specific role grants, real assigned plants, and per-account direct URL behavior remain **not verified**.

### Role/module conclusions and discrepancies

- Backend `ROLES` contains exactly the 12 BRD codes; built-in role names substantially match. Runtime DB roles are source of truth (`rbac/catalog.py` module header and security profile loader), so catalog defaults do not prove a tenant’s database roles equal these defaults.
- All 11 non-Operator roles include `home` and `approvals`; Operator omits both, matching the BRD statement. Frontend navigation is derived from `/me` module/permission data (`src/app/session.tsx:15-21,70-75`; `src/app/nav.ts:26-76,79-89`).
- BRD says every role can apply for leave and submit Kaizen. Backend role grants include `leave.apply` and `kaizen.submit` for every built-in role (catalog entries above). Frontend has My leave and Kaizen routes; actual account grants remain unverified.
- BRD’s “Plant Head: all except integrations, go-live, benchmark” does not enumerate those capabilities as concrete module codes. Backend grants a Plant Head `admin` module but not the `admin` permission; current UI allows Company settings viewing while administration mutations remain permission gated. Confirm whether this precisely matches V-Rub’s intended read-only access.
- Backend has implementation-added `item.manage`, `customer.manage`, `refdata.manage`, route/BOM permissions and other P2/P4 grants beyond BRD’s original table. These are not additional roles; their exact owner-approved allocation is not stated in the BRD and should be confirmed with Deepak/product owner.
- Plant access is user assignment, not role identity. Backend profile loads `user_unit_scope`; empty scope is converted to `None`, which source treats as all units (`security.py:153-168`, `:42,64-66`). Frontend session reads `/me` and active units (`session.tsx:15-21,70-75`) and filters/labels scope. Since authenticated responses were not safely inspected, no role’s actual unit assignment or live list/report/detail enforcement is verified. The empty-scope-means-all convention is a high-priority owner confirmation.

### Frontend route/page inventory

Production source has **187 explicit `<Route path>` declarations and 14 index declarations** across `src/App.tsx` and the module route trees. Parent module routes are in `App.tsx`; module-relative paths below mount under the matching prefix. The internal route-tree files are:

| Route family | Declared module-relative page paths | Source |
|---|---|---|
| Authentication/public | `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/verified`, `/two-factor`, `/setup-2fa`, `/accept-invitation/:id`, `/no-access`, `/approve/:token`, `/notifications`, `/home`, catch-all | `src/App.tsx` |
| Approvals | index inbox, `delegations`, `:id` | `src/modules/approvals.tsx` |
| Admin | index, `users`, `users/new`, `users/:id`, `roles`, `approval-rules`, `approval-rules/new`, `approval-rules/:id`, `settings`, `audit-log`, `jobs`, `:key` | `src/modules/admin.tsx` |
| Engineering | items list/new/detail, BOM list/new/detail, routes list/new/detail | `src/modules/engineering.tsx` |
| Procurement | indents, my-indents, indents/new/detail, RFQs/new/detail, purchase-orders/new/detail, late | `src/modules/procurement.tsx` |
| Inventory | stock, lots/detail, GRNs/detail, issues/new/detail, transfers/new/detail, counts/new/detail, reservations, reports | `src/modules/inventory.tsx` |
| Manufacturing | board, work-orders/new/detail, lots/new/detail, batches/new/detail, compounds/new/detail, machines/new/detail, moulds/detail, shift-entries/new, reports | `src/modules/manufacturing.tsx` |
| Quality | queue, inspections/detail, holds/detail, NCR/new/detail, plans/new/detail, instruments/new/detail | `src/modules/quality.tsx` |
| Sales | orders/new/detail, quotes/new/detail, prices, dispatches/detail/packing-list, invoices/detail, challans/new/detail, schedule-imports/new/detail, scrap-sales/new/detail, inter-unit/detail | `src/modules/sales.tsx` |
| Finance | bills/new/detail, payments/detail, receipts/new/detail, receivables/detail/statement, journals/new/detail, accounts/detail, periods, assets/new/detail, depreciation-runs/detail, TDS, statements, returns/detail | `src/modules/finance.tsx` |
| People / maintenance / self-service / Kaizen | PM/new/detail, breakdowns/new/detail, moulds, reliability, leave, leaves/detail, appraisals/detail, me, employees/new/detail, attendance, calendar, leave-types, Kaizen index/new/detail | `src/modules/people.tsx` |
| Master data | plants/new/detail, departments/new/detail, stores/new/detail, customers/new/detail, vendors/new/detail, reference, tax-codes, categories, UOM | `src/modules/masters.tsx` |

The full route declarations were counted from source, and primary path families are listed above; `App.tsx` contains 16 module wildcard routes, a notifications route, legacy `/home` redirect and 10 auth/public paths. Some module path trees are rendered through nested `<Routes>` and dynamic arrays. This route inventory does not assert every page has complete BRD workflows; the endpoint tables and unresolved action-level review remain the integration evidence.

### Route/permission behavior observed in source

`src/app/routeAccess.ts:22-90` declares write-screen permission rules then module-area rules. `:110-121` checks Operator’s Approvals exclusion, module and permissions; unknown URL path patterns default to allowed at this helper level, while `App.tsx` still resolves actual registered pages/catch-all. `src/pages/Status.tsx:38-74` applies `ModuleGuard` / `RouteGuard`; `src/app/nav.ts:79-89` independently filters menu items. For known module pages, the parent wildcard `RouteGuard` runs before the module component mounts. Create-route permissions cover the visible `/new` route set in `routeAccess.ts:24-60`; action buttons on detail/list pages have separate per-action permission and record-state conditions. The full button/action-state comparison remains in progress.

`src/App.tsx:54-70` shows the root landing behavior and `/home` redirect. `src/app/routeAccess.ts:132-138` returns `/manufacturing/board` as Operator landing only if permitted; if Manufacturing access is absent it returns `/` and the root displays an access message. The sign-in requested-destination handling is a separate path and must be checked against role/module guard before claiming all deep links are safe.

### Responsive/dashboard evidence

The shared dashboard is role-switched in `src/pages/Home.tsx:103-222,260-481`; role-specific data hooks are enabled only for selected module grants/role combinations. Home tile query loading/error/empty/populated states and plant labels are implemented in the updated source. `src/app/AppShell.tsx:122-137` contains desktop navigation and modal/drawer mobile navigation; it uses the same `visibleNav()` model for both. Responsive behavior is source-verified only; no viewport/browser visual run was performed in this audit. The API scan found no personal work-assignment field for Operator in the WIP summary, so displaying generic stage counts must not be interpreted as assigned tasks.
## Stage 12 — Backend authorization and plant-scope source ledger for all 487 operations (draft)

Each row below is matched by HTTP method and full OpenAPI path to the backend route decorator in the checked-out `dev` source; the match count was 487/487. The primary access label is resolved from the handler dependency and module-local `requires(...)` / `requires_module(...)` alias where available. Direct guards below are source tokens in the route function, not proof of runtime outcome. OpenAPI security remains undeclared. A scope marker is reported only when visible in the handler body; absent direct markers may be enforced in called helpers/query SQL/RLS and require code-flow review.

| Operation | Backend handler evidence | Access dependency / explicit guard | Plant-scope evidence in handler |
|---|---|---|---|
| `GET /api/v1/admin/approval-rules` | `apps/api/src/heyyerp_api/workflow/rules.py:127` `list_rules` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/approval-rules` | `apps/api/src/heyyerp_api/workflow/rules.py:144` `create_rule` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/approval-rules/{rule_id}` | `apps/api/src/heyyerp_api/workflow/rules.py:136` `get_rule` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/admin/approval-rules/{rule_id}` | `apps/api/src/heyyerp_api/workflow/rules.py:173` `replace_rule` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/approval-rules/{rule_id}/retire` | `apps/api/src/heyyerp_api/workflow/rules.py:204` `retire_rule` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/audit-log` | `apps/api/src/heyyerp_api/admin/audit.py:27` `list_audit_log` | manage=permission:admin | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/admin/gsp-jobs` | `apps/api/src/heyyerp_api/gsp/api.py:277` `gsp_jobs` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/gsp-jobs/{job_id}/retry` | `apps/api/src/heyyerp_api/gsp/api.py:291` `retry_gsp_job` | admin=permission:admin; function guard: may_see_unit(head["from_unit_id"]); may_see_unit(head["to_unit_id"])): | require_in_scope write/record target, may_see_unit record check |
| `GET /api/v1/admin/jobs` | `apps/api/src/heyyerp_api/notify/api.py:97` `jobs` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/jobs/run` | `apps/api/src/heyyerp_api/notify/api.py:114` `run_now` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/modules` | `apps/api/src/heyyerp_api/admin/roles.py:143` `list_modules` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/notifications/{notification_id}/retry` | `apps/api/src/heyyerp_api/notify/api.py:122` `retry` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/permissions` | `apps/api/src/heyyerp_api/admin/roles.py:137` `list_permissions` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/portal-users` | `apps/api/src/heyyerp_api/admin/portal_users.py:56` `listing` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/portal-users` | `apps/api/src/heyyerp_api/admin/portal_users.py:65` `open_access` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/portal-users/{portal_user_id}/deactivate` | `apps/api/src/heyyerp_api/admin/portal_users.py:92` `close_access` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/roles` | `apps/api/src/heyyerp_api/admin/roles.py:148` `list_roles` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/roles` | `apps/api/src/heyyerp_api/admin/roles.py:158` `create_role` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/roles/{role_id}` | `apps/api/src/heyyerp_api/admin/roles.py:153` `get_role` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/admin/roles/{role_id}` | `apps/api/src/heyyerp_api/admin/roles.py:181` `update_role` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/admin/settings/{key}` | `apps/api/src/heyyerp_api/business_rules/api.py:53` `change_rule` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/settings/{key}/history` | `apps/api/src/heyyerp_api/business_rules/api.py:59` `rule_history` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/terminals` | `apps/api/src/heyyerp_api/admin/terminals.py:38` `list_terminals` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/terminals` | `apps/api/src/heyyerp_api/admin/terminals.py:44` `register_terminal` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/terminals/{terminal_id}/disable` | `apps/api/src/heyyerp_api/admin/terminals.py:51` `disable_terminal` | admin=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/users` | `apps/api/src/heyyerp_api/admin/users.py:119` `list_users` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/users` | `apps/api/src/heyyerp_api/admin/users.py:154` `create_user` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/admin/users/{user_id}` | `apps/api/src/heyyerp_api/admin/users.py:146` `get_user` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/admin/users/{user_id}` | `apps/api/src/heyyerp_api/admin/users.py:282` `update_user` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/users/{user_id}/reset-password` | `apps/api/src/heyyerp_api/admin/users.py:257` `reset_password` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/admin/users/invite` | `apps/api/src/heyyerp_api/admin/users.py:238` `invite_user` | manage=permission:admin | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/admin/users/shop-floor` | `apps/api/src/heyyerp_api/admin/users.py:206` `add_shop_floor_worker` | manage=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/ai/ask` | `apps/api/src/heyyerp_api/ai/api.py:174` `ask` | copilot=permission:ai | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/ai/extract` | `apps/api/src/heyyerp_api/ai/api.py:275` `extract` | read_ctx (custom/auth dependency); function guard: has_permission(ctx.principal, NEEDS[body.kind]): | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/approvals` | `apps/api/src/heyyerp_api/workflow/api.py:91` `list_approvals` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/approvals` | `apps/api/src/heyyerp_api/workflow/api.py:85` `submit_for_approval` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/approvals/{approval_id}` | `apps/api/src/heyyerp_api/workflow/api.py:116` `get_approval` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/approvals/{approval_id}/decide` | `apps/api/src/heyyerp_api/workflow/api.py:122` `decide` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/approvals/bulk-approve` | `apps/api/src/heyyerp_api/workflow/api.py:137` `bulk_approve` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/approvals/count` | `apps/api/src/heyyerp_api/workflow/api.py:104` `my_count` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/approvals/delegations` | `apps/api/src/heyyerp_api/workflow/delegation.py:90` `list_delegations` | read_ctx (custom/auth dependency); function guard: has_permission(ctx.principal, "approval.view_all"): | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/approvals/delegations` | `apps/api/src/heyyerp_api/workflow/delegation.py:57` `delegate` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/approvals/delegations/{delegation_id}/revoke` | `apps/api/src/heyyerp_api/workflow/delegation.py:106` `revoke` | read_ctx (custom/auth dependency); function guard: has_permission( | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/approvals/sla-sweep` | `apps/api/src/heyyerp_api/workflow/api.py:110` `sla_sweep` | sweep_permission=permission:admin | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/attachments` | `apps/api/src/heyyerp_api/hr/attachments.py:129` `list_files` | signed_in=permission:kaizen.submit | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/attachments` | `apps/api/src/heyyerp_api/hr/attachments.py:93` `upload` | signed_in=permission:kaizen.submit | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/attachments/{attachment_id}/content` | `apps/api/src/heyyerp_api/hr/attachments.py:140` `download` | signed_in=permission:kaizen.submit | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/attachments/{attachment_id}/remove` | `apps/api/src/heyyerp_api/hr/attachments.py:153` `remove` | signed_in=permission:kaizen.submit; function guard: has_permission(ctx.principal, managers[row["entity_type"]]) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/finance/account-roles` | `apps/api/src/heyyerp_api/finance/accounts.py:238` `list_roles` | read=module:finance | require_in_scope write/record target |
| `PUT /api/v1/finance/account-roles` | `apps/api/src/heyyerp_api/finance/accounts.py:248` `set_role` | manage=permission:fin.voucher | require_in_scope write/record target |
| `GET /api/v1/finance/accounts` | `apps/api/src/heyyerp_api/finance/accounts.py:177` `list_accounts` | read=module:finance; function guard: may_see_unit(row["unit_id"]): | scope_clause read filter, may_see_unit record check |
| `POST /api/v1/finance/accounts` | `apps/api/src/heyyerp_api/finance/accounts.py:158` `create_account` | manage=permission:fin.voucher | require_in_scope write/record target |
| `GET /api/v1/finance/accounts/{account_id}` | `apps/api/src/heyyerp_api/finance/accounts.py:208` `get_account` | read=module:finance | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/finance/accounts/{account_id}` | `apps/api/src/heyyerp_api/finance/accounts.py:216` `update_account` | manage=permission:fin.voucher | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/finance/accounts/{account_id}/ledger` | `apps/api/src/heyyerp_api/finance/journals.py:457` `account_ledger` | read=module:finance; function guard: may_see_unit(account["unit_id"]): | may_see_unit record check |
| `POST /api/v1/finance/accounts/seed-default` | `apps/api/src/heyyerp_api/finance/accounts.py:134` `seed_default` | manage=permission:fin.voucher | require_in_scope write/record target |
| `GET /api/v1/finance/assets` | `apps/api/src/heyyerp_api/finance/assets.py:413` `list_assets` | read=module:finance | scope_clause read filter |
| `POST /api/v1/finance/assets` | `apps/api/src/heyyerp_api/finance/assets.py:243` `register_asset` | manage=permission:asset.manage | require_in_scope write/record target |
| `GET /api/v1/finance/assets/{asset_id}` | `apps/api/src/heyyerp_api/finance/assets.py:438` `get_asset` | read=module:finance | require_in_scope write/record target |
| `PATCH /api/v1/finance/assets/{asset_id}` | `apps/api/src/heyyerp_api/finance/assets.py:273` `update_asset` | manage=permission:asset.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/assets/{asset_id}/dispose` | `apps/api/src/heyyerp_api/finance/assets.py:381` `dispose` | manage=permission:asset.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/assets/{asset_id}/sale-approval` | `apps/api/src/heyyerp_api/finance/assets.py:357` `request_sale_approval` | manage=permission:asset.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/finance/bills` | `apps/api/src/heyyerp_api/finance/bills.py:300` `list_bills` | read=module:finance | scope_clause read filter |
| `POST /api/v1/finance/bills` | `apps/api/src/heyyerp_api/finance/bills.py:192` `enter_bill` | manage=permission:fin.bill | require_in_scope write/record target |
| `GET /api/v1/finance/bills/{bill_id}` | `apps/api/src/heyyerp_api/finance/bills.py:328` `get_bill` | read=module:finance | scope_clause read filter |
| `POST /api/v1/finance/bills/{bill_id}/book` | `apps/api/src/heyyerp_api/finance/bills.py:366` `book_bill` | manage=permission:fin.bill | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/bills/{bill_id}/cancel` | `apps/api/src/heyyerp_api/finance/bills.py:424` `cancel_bill` | manage=permission:fin.bill | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/bills/{bill_id}/submit` | `apps/api/src/heyyerp_api/finance/bills.py:352` `submit_bill` | manage=permission:fin.bill | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/finance/consolidation` | `apps/api/src/heyyerp_api/finance/consolidation.py:49` `consolidation` | read=module:finance | scope_clause read filter |
| `GET /api/v1/finance/costing/lots/{prod_lot_id}` | `apps/api/src/heyyerp_api/finance/costing.py:121` `lot_cost` | read=module:finance | require_in_scope write/record target |
| `PUT /api/v1/finance/costing/standard/{item_id}` | `apps/api/src/heyyerp_api/finance/costing.py:98` `set_standard` | manage=permission:fin.voucher | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/finance/customers/{customer_id}/statement` | `apps/api/src/heyyerp_api/finance/receivables.py:408` `customer_statement` | read=module:finance | require_in_scope write/record target |
| `GET /api/v1/finance/depreciation-runs` | `apps/api/src/heyyerp_api/finance/assets.py:608` `list_runs` | read=module:finance | require_in_scope write/record target |
| `POST /api/v1/finance/depreciation-runs` | `apps/api/src/heyyerp_api/finance/assets.py:495` `create_run` | manage=permission:asset.manage | require_in_scope write/record target |
| `GET /api/v1/finance/depreciation-runs/{run_id}` | `apps/api/src/heyyerp_api/finance/assets.py:619` `get_run` | read=module:finance | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/depreciation-runs/{run_id}/cancel` | `apps/api/src/heyyerp_api/finance/assets.py:586` `cancel_run` | manage=permission:asset.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/depreciation-runs/{run_id}/post` | `apps/api/src/heyyerp_api/finance/assets.py:550` `post_run` | manage=permission:asset.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/finance/export/vouchers` | `apps/api/src/heyyerp_api/finance/export.py:84` `vouchers` | manage=permission:fin.voucher | require_in_scope write/record target |
| `GET /api/v1/finance/journals` | `apps/api/src/heyyerp_api/finance/journals.py:336` `list_journals` | read=module:finance | scope_clause read filter |
| `POST /api/v1/finance/journals` | `apps/api/src/heyyerp_api/finance/journals.py:231` `draft_journal` | manage=permission:fin.voucher | scope_clause read filter, require_in_scope write/record target |
| `DELETE /api/v1/finance/journals/{journal_id}` | `apps/api/src/heyyerp_api/finance/journals.py:277` `delete_draft` | manage=permission:fin.voucher | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/finance/journals/{journal_id}` | `apps/api/src/heyyerp_api/finance/journals.py:369` `get_journal` | read=module:finance | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `PUT /api/v1/finance/journals/{journal_id}` | `apps/api/src/heyyerp_api/finance/journals.py:261` `edit_draft` | manage=permission:fin.voucher | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/journals/{journal_id}/post` | `apps/api/src/heyyerp_api/finance/journals.py:288` `post_journal` | manage=permission:fin.voucher | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/finance/journals/{journal_id}/reverse` | `apps/api/src/heyyerp_api/finance/journals.py:299` `reverse_journal` | manage=permission:fin.voucher | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/finance/payment-proposals` | `apps/api/src/heyyerp_api/finance/payments.py:192` `proposals` | read=module:finance | require_in_scope write/record target |
| `POST /api/v1/finance/payment-runs` | `apps/api/src/heyyerp_api/finance/payments.py:246` `create_run` | pay=permission:fin.pay | require_in_scope write/record target |
| `GET /api/v1/finance/payment-runs/{run_id}/bank-file` | `apps/api/src/heyyerp_api/finance/payments.py:392` `bank_file` | pay=permission:fin.pay | scope_clause read filter |
| `GET /api/v1/finance/payments` | `apps/api/src/heyyerp_api/finance/payments.py:355` `list_payments` | read=module:finance | scope_clause read filter |
| `POST /api/v1/finance/payments` | `apps/api/src/heyyerp_api/finance/payments.py:270` `create_single_payment` | pay=permission:fin.pay | scope_clause read filter, require_in_scope write/record target |
| `GET /api/v1/finance/payments/{payment_id}` | `apps/api/src/heyyerp_api/finance/payments.py:383` `get_payment` | read=module:finance | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/finance/payments/{payment_id}/cancel` | `apps/api/src/heyyerp_api/finance/payments.py:343` `cancel_payment` | pay=permission:fin.pay | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/finance/payments/{payment_id}/pay` | `apps/api/src/heyyerp_api/finance/payments.py:296` `pay_payment` | pay=permission:fin.pay | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/finance/periods` | `apps/api/src/heyyerp_api/finance/period.py:125` `list_periods` | read=module:finance | scope_clause read filter, require_in_scope write/record target |
| `POST /api/v1/finance/periods/close` | `apps/api/src/heyyerp_api/finance/period.py:161` `close_period` | manage=permission:fin.voucher | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/periods/reopen` | `apps/api/src/heyyerp_api/finance/period.py:185` `reopen_period` | admin=permission:admin | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/finance/receipts` | `apps/api/src/heyyerp_api/finance/receivables.py:261` `list_receipts` | read=module:finance | scope_clause read filter |
| `POST /api/v1/finance/receipts` | `apps/api/src/heyyerp_api/finance/receivables.py:161` `enter_receipt` | manage=permission:fin.voucher | scope_clause read filter, require_in_scope write/record target |
| `GET /api/v1/finance/receipts/{payment_id}` | `apps/api/src/heyyerp_api/finance/receivables.py:294` `get_receipt` | read=module:finance | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/receipts/{payment_id}/apply` | `apps/api/src/heyyerp_api/finance/receivables.py:218` `apply_receipt` | manage=permission:fin.voucher | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/finance/receipts/{payment_id}/reverse` | `apps/api/src/heyyerp_api/finance/receivables.py:236` `reverse_receipt` | manage=permission:fin.voucher | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/finance/receivables/ageing` | `apps/api/src/heyyerp_api/finance/receivables.py:327` `ageing` | read=module:finance | require_in_scope write/record target |
| `GET /api/v1/finance/receivables/collections` | `apps/api/src/heyyerp_api/finance/receivables.py:369` `collections` | read=module:finance | require_in_scope write/record target |
| `GET /api/v1/finance/tds` | `apps/api/src/heyyerp_api/finance/tds.py:213` `list_entries` | read=module:finance | scope_clause read filter |
| `POST /api/v1/finance/tds` | `apps/api/src/heyyerp_api/finance/tds.py:103` `deduct` | manage=permission:fin.bill | require_in_scope write/record target |
| `POST /api/v1/finance/tds/{entry_id}/cancel` | `apps/api/src/heyyerp_api/finance/tds.py:160` `cancel` | manage=permission:fin.bill | require_in_scope write/record target |
| `POST /api/v1/finance/tds/deposit` | `apps/api/src/heyyerp_api/finance/tds.py:182` `deposit` | manage=permission:fin.bill | require_in_scope write/record target |
| `GET /api/v1/finance/tds/summary` | `apps/api/src/heyyerp_api/finance/tds.py:243` `summary` | read=module:finance | require_in_scope write/record target |
| `POST /api/v1/finance/tds/summary/prepare` | `apps/api/src/heyyerp_api/finance/tds.py:258` `prepare_return` | manage=permission:fin.bill | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/finance/trial-balance` | `apps/api/src/heyyerp_api/finance/journals.py:403` `trial_balance` | read=module:finance | require_in_scope write/record target |
| `GET /api/v1/finance/vendors/{vendor_id}/bank-account` | `apps/api/src/heyyerp_api/finance/payments.py:446` `get_bank_account` | pay=permission:fin.pay | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/finance/vendors/{vendor_id}/bank-account` | `apps/api/src/heyyerp_api/finance/payments.py:424` `set_bank_account` | pay=permission:fin.pay | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/gst/gstr2b/reconcile` | `apps/api/src/heyyerp_api/finance/gst.py:280` `reconcile` | manage=permission:gst | require_in_scope write/record target |
| `GET /api/v1/gst/returns` | `apps/api/src/heyyerp_api/finance/gst.py:304` `list_returns` | read=module:gst | require_in_scope write/record target |
| `POST /api/v1/gst/returns` | `apps/api/src/heyyerp_api/finance/gst.py:264` `prepare` | manage=permission:gst | require_in_scope write/record target |
| `GET /api/v1/gst/returns/{return_id}` | `apps/api/src/heyyerp_api/finance/gst.py:316` `get_return` | read=module:gst | require_in_scope write/record target |
| `POST /api/v1/gst/returns/{return_id}/file` | `apps/api/src/heyyerp_api/finance/gst.py:290` `mark_filed` | manage=permission:gst | require_in_scope write/record target |
| `GET /api/v1/health/live` | `apps/api/src/heyyerp_api/api/health.py:20` `liveness` | public liveness/readiness (no ERP principal dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/health/ready` | `apps/api/src/heyyerp_api/api/health.py:25` `readiness` | public liveness/readiness (no ERP principal dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/hr/appraisals` | `apps/api/src/heyyerp_api/hr/appraisals.py:238` `list_appraisals` | apply_leave (custom/auth dependency); function guard: has_permission(ctx.principal, "hr.manage"): | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/hr/appraisals/{appraisal_id}` | `apps/api/src/heyyerp_api/hr/appraisals.py:272` `get_appraisal` | apply_leave (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/hr/appraisals/{appraisal_id}/hr-score` | `apps/api/src/heyyerp_api/hr/appraisals.py:181` `hr_score` | manage (resolve in source) | require_in_scope write/record target |
| `POST /api/v1/hr/appraisals/{appraisal_id}/manager` | `apps/api/src/heyyerp_api/hr/appraisals.py:153` `manager_review` | apply_leave (custom/auth dependency); function guard: has_permission(ctx.principal, "hr.manage"); may_see_unit(row["unit_id"])) | may_see_unit record check |
| `POST /api/v1/hr/appraisals/{appraisal_id}/reopen` | `apps/api/src/heyyerp_api/hr/appraisals.py:199` `reopen` | manage (resolve in source) | require_in_scope write/record target |
| `POST /api/v1/hr/appraisals/{appraisal_id}/self` | `apps/api/src/heyyerp_api/hr/appraisals.py:136` `self_review` | apply_leave (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/hr/appraisals/open` | `apps/api/src/heyyerp_api/hr/appraisals.py:112` `open_cycle` | manage (resolve in source) | require_in_scope write/record target |
| `GET /api/v1/hr/attendance` | `apps/api/src/heyyerp_api/hr/attendance.py:173` `list_attendance` | read (resolve in source) | scope_clause read filter |
| `POST /api/v1/hr/attendance` | `apps/api/src/heyyerp_api/hr/attendance.py:125` `record` | manage (resolve in source) | require_in_scope write/record target |
| `POST /api/v1/hr/attendance/import` | `apps/api/src/heyyerp_api/hr/attendance.py:145` `import_attendance` | manage (resolve in source); function guard: may_see_unit(employee["unit_id"]): | may_see_unit record check |
| `POST /api/v1/hr/attendance/punch-log` | `apps/api/src/heyyerp_api/hr/punches.py:172` `load_punch_log` | manage (resolve in source); function guard: may_see_unit(e["unit_id"])} | may_see_unit record check |
| `GET /api/v1/hr/attendance/summary` | `apps/api/src/heyyerp_api/hr/attendance.py:201` `summary` | read (resolve in source) | require_in_scope write/record target |
| `GET /api/v1/hr/employees` | `apps/api/src/heyyerp_api/hr/employees.py:284` `list_employees` | read=module:hr | scope_clause read filter |
| `POST /api/v1/hr/employees` | `apps/api/src/heyyerp_api/hr/employees.py:204` `create_employee` | manage=permission:hr.manage | require_in_scope write/record target |
| `GET /api/v1/hr/employees/{employee_id}` | `apps/api/src/heyyerp_api/hr/employees.py:323` `get_employee` | read=module:hr | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/hr/employees/{employee_id}` | `apps/api/src/heyyerp_api/hr/employees.py:226` `update_employee` | manage=permission:hr.manage | require_in_scope write/record target |
| `POST /api/v1/hr/employees/{employee_id}/exit` | `apps/api/src/heyyerp_api/hr/employees.py:253` `exit_employee` | manage=permission:hr.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/hr/employees/{employee_id}/reinstate` | `apps/api/src/heyyerp_api/hr/employees.py:273` `reinstate_employee` | manage=permission:hr.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/hr/employees/{employee_id}/team` | `apps/api/src/heyyerp_api/hr/employees.py:328` `team` | apply_leave=permission:leave.apply | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/hr/holidays` | `apps/api/src/heyyerp_api/hr/calendar.py:173` `list_holidays` | apply_leave (custom/auth dependency) | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/hr/holidays` | `apps/api/src/heyyerp_api/hr/calendar.py:110` `add_holiday` | manage (resolve in source) | require_in_scope write/record target |
| `PATCH /api/v1/hr/holidays/{holiday_id}` | `apps/api/src/heyyerp_api/hr/calendar.py:151` `change_holiday` | manage (resolve in source) | require_in_scope write/record target |
| `POST /api/v1/hr/holidays/bulk` | `apps/api/src/heyyerp_api/hr/calendar.py:129` `add_holidays` | manage (resolve in source) | require_in_scope write/record target |
| `GET /api/v1/hr/leave-balances` | `apps/api/src/heyyerp_api/hr/leave.py:366` `balances` | apply_leave (custom/auth dependency) | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/hr/leave-balances/adjust` | `apps/api/src/heyyerp_api/hr/leave.py:407` `adjust` | manage (resolve in source); function guard: may_see_unit(employee["unit_id"]): | may_see_unit record check |
| `GET /api/v1/hr/leave-calendar` | `apps/api/src/heyyerp_api/hr/leave.py:444` `calendar` | read (resolve in source) | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/hr/leave-types` | `apps/api/src/heyyerp_api/hr/employees.py:350` `list_leave_types` | apply_leave=permission:leave.apply | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/hr/leave-types` | `apps/api/src/heyyerp_api/hr/employees.py:355` `create_leave_type` | manage=permission:hr.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/hr/leave-types/{leave_type_id}` | `apps/api/src/heyyerp_api/hr/employees.py:369` `update_leave_type` | manage=permission:hr.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/hr/leave-types/seed-default` | `apps/api/src/heyyerp_api/hr/employees.py:386` `seed_leave_types` | manage=permission:hr.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/hr/leaves` | `apps/api/src/heyyerp_api/hr/leave.py:322` `list_leaves` | apply_leave (custom/auth dependency); function guard: has_permission(ctx.principal, "hr.manage") | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/hr/leaves` | `apps/api/src/heyyerp_api/hr/leave.py:184` `apply` | apply_leave (custom/auth dependency); function guard: has_permission(ctx.principal, "hr.manage"); may_see_unit(employee["unit_id"])): | may_see_unit record check |
| `GET /api/v1/hr/leaves/{request_id}` | `apps/api/src/heyyerp_api/hr/leave.py:360` `get_leave` | apply_leave (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/hr/leaves/{request_id}/cancel` | `apps/api/src/heyyerp_api/hr/leave.py:290` `cancel` | apply_leave (custom/auth dependency); function guard: has_permission(ctx.principal, "hr.manage")): | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/hr/me` | `apps/api/src/heyyerp_api/hr/employees.py:313` `me` | apply_leave=permission:leave.apply | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/hr/shifts` | `apps/api/src/heyyerp_api/hr/calendar.py:239` `list_shifts` | apply_leave (custom/auth dependency) | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/hr/shifts` | `apps/api/src/heyyerp_api/hr/calendar.py:194` `add_shift` | manage (resolve in source) | require_in_scope write/record target |
| `PATCH /api/v1/hr/shifts/{shift_id}` | `apps/api/src/heyyerp_api/hr/calendar.py:215` `change_shift` | manage (resolve in source) | require_in_scope write/record target |
| `GET /api/v1/inventory/ageing` | `apps/api/src/heyyerp_api/inventory/stock.py:217` `ageing` | read=module:inventory | scope_clause read filter |
| `GET /api/v1/inventory/counts` | `apps/api/src/heyyerp_api/inventory/counts.py:160` `list_counts` | read=module:inventory | scope_clause read filter |
| `POST /api/v1/inventory/counts` | `apps/api/src/heyyerp_api/inventory/counts.py:153` `start_count` | write=permission:inv.count | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/inventory/counts/{count_id}` | `apps/api/src/heyyerp_api/inventory/counts.py:185` `get_count` | read=module:inventory | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/counts/{count_id}/cancel` | `apps/api/src/heyyerp_api/inventory/counts.py:234` `cancel_count` | write=permission:inv.count | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/inventory/counts/{count_id}/lines` | `apps/api/src/heyyerp_api/inventory/counts.py:193` `enter_counts` | write=permission:inv.count | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/counts/{count_id}/recount` | `apps/api/src/heyyerp_api/inventory/counts.py:245` `recount` | write=permission:inv.count | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/counts/{count_id}/scan` | `apps/api/src/heyyerp_api/inventory/counts.py:211` `count_by_scan` | write=permission:inv.count | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/counts/{count_id}/submit` | `apps/api/src/heyyerp_api/inventory/counts.py:255` `submit_count` | write=permission:inv.count | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/inventory/expiring` | `apps/api/src/heyyerp_api/inventory/stock.py:273` `expiring` | read=module:inventory | scope_clause read filter |
| `POST /api/v1/inventory/grn-lines/{grn_line_id}/inspect` | `apps/api/src/heyyerp_api/inventory/grn.py:245` `inspect_line` | decide_qa=permission:qa.approve; function guard: may_see_unit(line["unit_id"]): | may_see_unit record check |
| `GET /api/v1/inventory/grns` | `apps/api/src/heyyerp_api/inventory/grn.py:128` `list_grns` | read=module:inventory | scope_clause read filter |
| `POST /api/v1/inventory/grns` | `apps/api/src/heyyerp_api/inventory/grn.py:163` `create_grn` | post_grn=permission:grn.post | require_in_scope write/record target |
| `GET /api/v1/inventory/grns/{grn_id}` | `apps/api/src/heyyerp_api/inventory/grn.py:155` `get_grn` | read=module:inventory | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/inventory/issues` | `apps/api/src/heyyerp_api/inventory/issues.py:397` `list_issues` | read=module:inventory | scope_clause read filter |
| `POST /api/v1/inventory/issues` | `apps/api/src/heyyerp_api/inventory/issues.py:389` `create_issue` | issue_stock_permission=permission:inv.issue | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/inventory/issues/{issue_id}` | `apps/api/src/heyyerp_api/inventory/issues.py:419` `get_issue` | read=module:inventory | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/issues/plan` | `apps/api/src/heyyerp_api/inventory/issues.py:207` `plan_issue` | issue_stock_permission=permission:inv.issue | scope_clause read filter |
| `GET /api/v1/inventory/lots/{lot_id}` | `apps/api/src/heyyerp_api/inventory/stock.py:108` `get_lot` | read=module:inventory | scope_clause read filter |
| `POST /api/v1/inventory/lots/{lot_id}/quarantine` | `apps/api/src/heyyerp_api/inventory/stock.py:122` `quarantine` | quality=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/inventory/lots/{lot_id}/trace` | `apps/api/src/heyyerp_api/inventory/transfers.py:330` `trace_lot` | read=module:inventory; function guard: may_see_unit(lot["unit_id"]): | may_see_unit record check |
| `POST /api/v1/inventory/lots/{lot_id}/unquarantine` | `apps/api/src/heyyerp_api/inventory/stock.py:129` `unquarantine` | quality=permission:qa.approve; function guard: may_see_unit(lot["unit_id"]): | may_see_unit record check |
| `GET /api/v1/inventory/purchase-returns` | `apps/api/src/heyyerp_api/inventory/returns.py:130` `list_returns` | read=module:inventory | scope_clause read filter |
| `GET /api/v1/inventory/purchase-returns/{return_id}` | `apps/api/src/heyyerp_api/inventory/returns.py:152` `get_return` | read=module:inventory | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/purchase-returns/{return_id}/apply` | `apps/api/src/heyyerp_api/inventory/returns.py:191` `apply_debit_note` | manage=permission:fin.bill | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/inventory/purchase-returns/{return_id}/debit-note` | `apps/api/src/heyyerp_api/inventory/returns.py:157` `issue_debit_note` | manage=permission:fin.bill | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/inventory/reconciliation` | `apps/api/src/heyyerp_api/inventory/stock.py:349` `reconciliation` | counting=permission:inv.count | scope_clause read filter |
| `GET /api/v1/inventory/reorder` | `apps/api/src/heyyerp_api/inventory/stock.py:305` `reorder` | read=module:inventory | scope_clause read filter |
| `GET /api/v1/inventory/reservations` | `apps/api/src/heyyerp_api/inventory/issues.py:472` `list_reservations` | read=module:inventory | scope_clause read filter |
| `POST /api/v1/inventory/reservations` | `apps/api/src/heyyerp_api/inventory/issues.py:436` `reserve_stock` | issue_stock_permission=permission:inv.issue | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `DELETE /api/v1/inventory/reservations/{reservation_id}` | `apps/api/src/heyyerp_api/inventory/issues.py:509` `release_one` | issue_stock_permission=permission:inv.issue | scope_clause read filter |
| `POST /api/v1/inventory/reservations/release` | `apps/api/src/heyyerp_api/inventory/issues.py:521` `release_reference` | issue_stock_permission=permission:inv.issue | scope_clause read filter |
| `GET /api/v1/inventory/scan` | `apps/api/src/heyyerp_api/labels/api.py:272` `scan` | scanner=module:inventory; function guard: may_see_unit(r["unit_id"])] | may_see_unit record check |
| `GET /api/v1/inventory/stock` | `apps/api/src/heyyerp_api/inventory/stock.py:71` `stock` | read=module:inventory | scope_clause read filter |
| `GET /api/v1/inventory/transfers` | `apps/api/src/heyyerp_api/inventory/transfers.py:164` `list_transfers` | read=module:inventory | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/inventory/transfers` | `apps/api/src/heyyerp_api/inventory/transfers.py:121` `create_transfer` | write=permission:inv.transfer; function guard: may_see_unit(source["unit_id"]): | may_see_unit record check |
| `GET /api/v1/inventory/transfers/{transfer_id}` | `apps/api/src/heyyerp_api/inventory/transfers.py:192` `get_transfer` | read=module:inventory | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/transfers/{transfer_id}/cancel` | `apps/api/src/heyyerp_api/inventory/transfers.py:200` `cancel_transfer` | write=permission:inv.transfer | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/inventory/transfers/{transfer_id}/dispatch` | `apps/api/src/heyyerp_api/inventory/transfers.py:211` `dispatch_transfer` | write=permission:inv.transfer; function guard: may_see_unit(head["from_unit_id"]): | may_see_unit record check |
| `POST /api/v1/inventory/transfers/{transfer_id}/receive` | `apps/api/src/heyyerp_api/inventory/transfers.py:253` `receive_transfer` | write=permission:inv.transfer; function guard: may_see_unit(head["to_unit_id"]): | may_see_unit record check |
| `GET /api/v1/inventory/valuation` | `apps/api/src/heyyerp_api/inventory/stock.py:161` `valuation` | read=module:inventory | scope_clause read filter |
| `GET /api/v1/kaizen` | `apps/api/src/heyyerp_api/hr/kaizen.py:401` `list_kaizen` | read=module:kaizen | scope_clause read filter |
| `POST /api/v1/kaizen` | `apps/api/src/heyyerp_api/hr/kaizen.py:192` `submit` | submit_perm=permission:kaizen.submit | require_in_scope write/record target |
| `GET /api/v1/kaizen/{kaizen_id}` | `apps/api/src/heyyerp_api/hr/kaizen.py:489` `get_kaizen` | read=module:kaizen | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/kaizen/{kaizen_id}` | `apps/api/src/heyyerp_api/hr/kaizen.py:249` `correct` | submit_perm=permission:kaizen.submit | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/kaizen/{kaizen_id}/cancel` | `apps/api/src/heyyerp_api/hr/kaizen.py:266` `cancel` | submit_perm=permission:kaizen.submit; function guard: has_permission(ctx.principal, "kaizen.manage")): | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/kaizen/{kaizen_id}/evaluate` | `apps/api/src/heyyerp_api/hr/kaizen.py:304` `evaluate` | manage=permission:kaizen.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/kaizen/{kaizen_id}/implemented` | `apps/api/src/heyyerp_api/hr/kaizen.py:326` `implemented` | submit_perm=permission:kaizen.submit; function guard: has_permission(ctx.principal, "kaizen.manage")): | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/kaizen/{kaizen_id}/resubmit` | `apps/api/src/heyyerp_api/hr/kaizen.py:282` `resubmit` | submit_perm=permission:kaizen.submit | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/kaizen/{kaizen_id}/reward-paid` | `apps/api/src/heyyerp_api/hr/kaizen.py:374` `reward_paid` | manage=permission:kaizen.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/kaizen/{kaizen_id}/savings` | `apps/api/src/heyyerp_api/hr/kaizen.py:393` `savings` | read=module:kaizen | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/kaizen/{kaizen_id}/savings` | `apps/api/src/heyyerp_api/hr/kaizen.py:346` `record_saving` | manage=permission:kaizen.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/kaizen/summary/year` | `apps/api/src/heyyerp_api/hr/kaizen.py:449` `summary` | read=module:kaizen | scope_clause read filter, require_in_scope write/record target |
| `GET /api/v1/labels/{kind}/{subject_id}` | `apps/api/src/heyyerp_api/labels/api.py:200` `print_label` | read_ctx (custom/auth dependency) | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/maintenance/breakdowns` | `apps/api/src/heyyerp_api/maintenance/breakdowns.py:205` `list_breakdowns` | read=module:maintenance | scope_clause read filter |
| `POST /api/v1/maintenance/breakdowns` | `apps/api/src/heyyerp_api/maintenance/breakdowns.py:122` `report_breakdown` | report=permission:mnt.breakdown | require_in_scope write/record target |
| `GET /api/v1/maintenance/breakdowns/{breakdown_id}` | `apps/api/src/heyyerp_api/maintenance/breakdowns.py:231` `get_breakdown` | read=module:maintenance | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/maintenance/breakdowns/{breakdown_id}/close` | `apps/api/src/heyyerp_api/maintenance/breakdowns.py:185` `close_breakdown` | manage=permission:mnt | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/maintenance/breakdowns/{breakdown_id}/spares` | `apps/api/src/heyyerp_api/maintenance/breakdowns.py:150` `use_spares` | manage=permission:mnt | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/maintenance/moulds-over-limit` | `apps/api/src/heyyerp_api/maintenance/pm.py:287` `over_limit` | read=module:maintenance | scope_clause read filter |
| `GET /api/v1/maintenance/moulds/{mould_id}/life` | `apps/api/src/heyyerp_api/maintenance/pm.py:282` `get_life` | read=module:maintenance | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/maintenance/moulds/{mould_id}/shots` | `apps/api/src/heyyerp_api/maintenance/pm.py:272` `add_shots` | record_shots=permission:mfg.entry | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/maintenance/pm-plans` | `apps/api/src/heyyerp_api/maintenance/pm.py:186` `list_plans` | read=module:maintenance | scope_clause read filter |
| `POST /api/v1/maintenance/pm-plans` | `apps/api/src/heyyerp_api/maintenance/pm.py:147` `create_plan` | manage=permission:mnt | require_in_scope write/record target |
| `GET /api/v1/maintenance/pm-plans/{plan_id}` | `apps/api/src/heyyerp_api/maintenance/pm.py:217` `get_plan` | read=module:maintenance | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/maintenance/pm-plans/{plan_id}` | `apps/api/src/heyyerp_api/maintenance/pm.py:170` `update_plan` | manage=permission:mnt | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/maintenance/pm-plans/{plan_id}/done` | `apps/api/src/heyyerp_api/maintenance/pm.py:222` `done` | manage=permission:mnt | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/maintenance/pm-plans/{plan_id}/history` | `apps/api/src/heyyerp_api/maintenance/pm.py:249` `history` | read=module:maintenance | require_in_scope write/record target |
| `GET /api/v1/maintenance/reliability` | `apps/api/src/heyyerp_api/maintenance/breakdowns.py:254` `reliability` | read=module:maintenance | require_in_scope write/record target |
| `GET /api/v1/manufacturing/batches` | `apps/api/src/heyyerp_api/manufacturing/batches.py:235` `list_batches` | read=module:manufacturing | scope_clause read filter |
| `POST /api/v1/manufacturing/batches` | `apps/api/src/heyyerp_api/manufacturing/batches.py:153` `weigh_batch` | move=permission:route.move | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/manufacturing/batches/{batch_id}` | `apps/api/src/heyyerp_api/manufacturing/batches.py:261` `get_batch` | read=module:manufacturing | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/manufacturing/batches/{batch_id}/mixed` | `apps/api/src/heyyerp_api/manufacturing/batches.py:280` `finish_mixing` | move=permission:route.move | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/manufacturing/batches/{batch_id}/qa` | `apps/api/src/heyyerp_api/manufacturing/batches.py:292` `decide_qa` | qa=permission:qa.approve | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/manufacturing/batches/{batch_id}/start-mixing` | `apps/api/src/heyyerp_api/manufacturing/batches.py:269` `start_mixing` | move=permission:route.move | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/manufacturing/batches/{batch_id}/used-in` | `apps/api/src/heyyerp_api/manufacturing/orders.py:774` `batch_used_in` | read=module:manufacturing | scope_clause read filter |
| `GET /api/v1/manufacturing/compounds` | `apps/api/src/heyyerp_api/manufacturing/compounds.py:168` `list_compounds` | read=module:manufacturing | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/manufacturing/compounds` | `apps/api/src/heyyerp_api/manufacturing/compounds.py:198` `create_compound` | manage=permission:mfg.plan | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/manufacturing/compounds/{compound_id}` | `apps/api/src/heyyerp_api/manufacturing/compounds.py:190` `get_compound` | read=module:manufacturing | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/manufacturing/compounds/{compound_id}` | `apps/api/src/heyyerp_api/manufacturing/compounds.py:224` `update_compound` | manage=permission:mfg.plan | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/manufacturing/compounds/{compound_id}/available` | `apps/api/src/heyyerp_api/manufacturing/batches.py:350` `available` | read=module:manufacturing | scope_clause read filter |
| `GET /api/v1/manufacturing/lots` | `apps/api/src/heyyerp_api/manufacturing/orders.py:558` `list_lots` | read=module:manufacturing | scope_clause read filter |
| `POST /api/v1/manufacturing/lots` | `apps/api/src/heyyerp_api/manufacturing/orders.py:455` `start_lot` | move_permission=permission:route.move | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/manufacturing/lots/{prod_lot_id}` | `apps/api/src/heyyerp_api/manufacturing/orders.py:585` `get_lot` | read=module:manufacturing | scope_clause read filter |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/move` | `apps/api/src/heyyerp_api/manufacturing/orders.py:607` `move_lot` | read_ctx (custom/auth dependency); function guard: has_permission(ctx.principal, needed): | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/pack` | `apps/api/src/heyyerp_api/manufacturing/orders.py:656` `pack_lot` | move_permission=permission:route.move | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/return-material` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:369` `return_material` | move=permission:route.move | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/manufacturing/lots/{prod_lot_id}/rework` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:336` `rework_lot` | move=permission:route.move | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/manufacturing/lots/{prod_lot_id}/trace` | `apps/api/src/heyyerp_api/manufacturing/orders.py:763` `trace_lot` | read=module:manufacturing | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/manufacturing/machines` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:131` `list_machines` | read=module:manufacturing | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/manufacturing/machines` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:157` `create_machine` | manage=permission:mfg.plan | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/manufacturing/machines/{machine_id}` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:141` `get_machine` | read=module:manufacturing; function guard: may_see_unit(row["unit_id"]): | require_in_scope write/record target, may_see_unit record check |
| `PATCH /api/v1/manufacturing/machines/{machine_id}` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:173` `update_machine` | manage=permission:mfg.plan | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/manufacturing/moulds` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:201` `list_moulds` | read=module:manufacturing | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/manufacturing/moulds` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:220` `create_mould` | manage=permission:mfg.plan | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/manufacturing/moulds/{mould_id}` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:211` `get_mould` | read=module:manufacturing; function guard: may_see_unit(row["unit_id"]): | may_see_unit record check |
| `PATCH /api/v1/manufacturing/moulds/{mould_id}` | `apps/api/src/heyyerp_api/manufacturing/equipment.py:239` `update_mould` | manage=permission:mfg.plan | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/manufacturing/mrp` | `apps/api/src/heyyerp_api/manufacturing/mrp.py:245` `get_plan` | read=module:manufacturing | require_in_scope write/record target |
| `POST /api/v1/manufacturing/mrp/indents` | `apps/api/src/heyyerp_api/manufacturing/mrp.py:253` `raise_indents` | raise_indent=permission:indent.raise | require_in_scope write/record target |
| `GET /api/v1/manufacturing/oee` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:278` `oee` | read=module:manufacturing | scope_clause read filter |
| `GET /api/v1/manufacturing/reconciliation` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:461` `reconcile_lots` | read=module:manufacturing; function guard: has_permission(ctx.principal, "mfg.plan") and not has_permission( | scope_clause read filter |
| `GET /api/v1/manufacturing/shift-entries` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:200` `list_shifts` | read=module:manufacturing | scope_clause read filter |
| `POST /api/v1/manufacturing/shift-entries` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:140` `record_shift` | enter=permission:mfg.entry | scope_clause read filter |
| `GET /api/v1/manufacturing/shift-entries/missing` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:241` `missing_entries` | read=module:manufacturing | scope_clause read filter |
| `POST /api/v1/manufacturing/shift-entries/voice` | `apps/api/src/heyyerp_api/manufacturing/voice.py:185` `from_voice` | enter=permission:mfg.entry | require_in_scope write/record target |
| `GET /api/v1/manufacturing/wip` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:429` `work_in_progress` | read=module:manufacturing | scope_clause read filter |
| `GET /api/v1/manufacturing/work-orders` | `apps/api/src/heyyerp_api/manufacturing/orders.py:212` `list_work_orders` | read=module:manufacturing | scope_clause read filter |
| `POST /api/v1/manufacturing/work-orders` | `apps/api/src/heyyerp_api/manufacturing/orders.py:174` `create_work_order` | plan=permission:mfg.plan; function guard: may_see_unit(body.unit_id): | may_see_unit record check |
| `GET /api/v1/manufacturing/work-orders/{work_order_id}` | `apps/api/src/heyyerp_api/manufacturing/orders.py:236` `get_work_order` | read=module:manufacturing | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/manufacturing/work-orders/{work_order_id}/cancel` | `apps/api/src/heyyerp_api/manufacturing/orders.py:268` `cancel_work_order` | plan=permission:mfg.plan | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/manufacturing/work-orders/{work_order_id}/complete` | `apps/api/src/heyyerp_api/manufacturing/orders.py:273` `complete_work_order` | plan=permission:mfg.plan | scope_clause read filter |
| `GET /api/v1/manufacturing/work-orders/{work_order_id}/material-variance` | `apps/api/src/heyyerp_api/manufacturing/shopfloor.py:497` `material_variance` | read=module:manufacturing | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/manufacturing/work-orders/{work_order_id}/release` | `apps/api/src/heyyerp_api/manufacturing/orders.py:263` `release_work_order` | plan=permission:mfg.plan | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/me` | `apps/api/src/heyyerp_api/api/me.py:26` `me` | authenticate (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/notifications` | `apps/api/src/heyyerp_api/notify/api.py:56` `mine` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/notifications/{notification_id}/read` | `apps/api/src/heyyerp_api/notify/api.py:85` `read_one` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/notifications/count` | `apps/api/src/heyyerp_api/notify/api.py:68` `unread_count` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/notifications/read-all` | `apps/api/src/heyyerp_api/notify/api.py:77` `read_all` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/org/departments` | `apps/api/src/heyyerp_api/masters/org.py:251` `list_departments` | read_ctx (custom/auth dependency) | scope_clause read filter |
| `POST /api/v1/org/departments` | `apps/api/src/heyyerp_api/masters/org.py:297` `create_department` | manage_org=permission:org.manage | require_in_scope write/record target |
| `GET /api/v1/org/departments/{department_id}` | `apps/api/src/heyyerp_api/masters/org.py:285` `get_department` | read_ctx (custom/auth dependency) | scope_clause read filter |
| `PATCH /api/v1/org/departments/{department_id}` | `apps/api/src/heyyerp_api/masters/org.py:318` `update_department` | manage_org=permission:org.manage | scope_clause read filter, require_in_scope write/record target |
| `GET /api/v1/org/stores` | `apps/api/src/heyyerp_api/masters/org.py:400` `list_stores` | read_ctx (custom/auth dependency) | scope_clause read filter |
| `POST /api/v1/org/stores` | `apps/api/src/heyyerp_api/masters/org.py:436` `create_store` | manage_org=permission:org.manage | require_in_scope write/record target |
| `GET /api/v1/org/stores/{store_id}` | `apps/api/src/heyyerp_api/masters/org.py:424` `get_store` | read_ctx (custom/auth dependency) | scope_clause read filter |
| `PATCH /api/v1/org/stores/{store_id}` | `apps/api/src/heyyerp_api/masters/org.py:453` `update_store` | manage_org=permission:org.manage | scope_clause read filter |
| `GET /api/v1/org/units` | `apps/api/src/heyyerp_api/masters/org.py:74` `list_units` | read_ctx (custom/auth dependency) | scope_clause read filter |
| `POST /api/v1/org/units` | `apps/api/src/heyyerp_api/masters/org.py:106` `create_unit` | manage_org=permission:org.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/org/units/{unit_id}` | `apps/api/src/heyyerp_api/masters/org.py:94` `get_unit` | read_ctx (custom/auth dependency) | scope_clause read filter |
| `PATCH /api/v1/org/units/{unit_id}` | `apps/api/src/heyyerp_api/masters/org.py:124` `update_unit` | manage_org=permission:org.manage | scope_clause read filter |
| `PUT /api/v1/org/units/{unit_id}/address` | `apps/api/src/heyyerp_api/gsp/api.py:253` `set_unit_address` | org_manage=permission:org.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/org/units/{unit_id}/print-profile` | `apps/api/src/heyyerp_api/sales/invoice_print.py:55` `get_profile` | manage_org=permission:org.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `PUT /api/v1/org/units/{unit_id}/print-profile` | `apps/api/src/heyyerp_api/sales/invoice_print.py:65` `set_profile` | manage_org=permission:org.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/parties/customers` | `apps/api/src/heyyerp_api/masters/parties.py:94` `list_customers` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/parties/customers` | `apps/api/src/heyyerp_api/masters/parties.py:128` `create_customer` | manage_customers=permission:customer.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/parties/customers/{customer_id}` | `apps/api/src/heyyerp_api/masters/parties.py:119` `get_customer` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/parties/customers/{customer_id}` | `apps/api/src/heyyerp_api/masters/parties.py:146` `update_customer` | manage_customers=permission:customer.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/parties/customers/{customer_id}/address` | `apps/api/src/heyyerp_api/gsp/api.py:265` `set_customer_address` | customer_manage=permission:customer.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/parties/vendors` | `apps/api/src/heyyerp_api/masters/parties.py:245` `list_vendors` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/parties/vendors` | `apps/api/src/heyyerp_api/masters/parties.py:279` `create_vendor` | manage_vendors=permission:vendor.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/parties/vendors/{vendor_id}` | `apps/api/src/heyyerp_api/masters/parties.py:270` `get_vendor` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/parties/vendors/{vendor_id}` | `apps/api/src/heyyerp_api/masters/parties.py:296` `update_vendor` | manage_vendors=permission:vendor.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/parties/vendors/{vendor_id}/deactivate` | `apps/api/src/heyyerp_api/masters/parties.py:329` `deactivate_vendor` | manage_vendors=permission:vendor.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/portal/dispatches` | `apps/api/src/heyyerp_api/portal/api.py:152` `shipments` | portal_user (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/portal/invoices` | `apps/api/src/heyyerp_api/portal/api.py:179` `invoices` | portal_user (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/portal/invoices/{invoice_id}/pdf` | `apps/api/src/heyyerp_api/portal/api.py:195` `invoice_pdf` | portal_user (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/portal/me` | `apps/api/src/heyyerp_api/portal/api.py:122` `me` | portal_user (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/portal/schedules` | `apps/api/src/heyyerp_api/portal/api.py:130` `schedules` | portal_user (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/procurement/cash-purchases` | `apps/api/src/heyyerp_api/procurement/cash.py:166` `listing` | read=module:procurement | scope_clause read filter |
| `POST /api/v1/procurement/cash-purchases` | `apps/api/src/heyyerp_api/procurement/cash.py:91` `record` | buyer=permission:cash.purchase | require_in_scope write/record target |
| `GET /api/v1/procurement/cash-purchases/{purchase_id}` | `apps/api/src/heyyerp_api/procurement/cash.py:190` `get_one` | read=module:procurement | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/procurement/cash-purchases/{purchase_id}/cancel` | `apps/api/src/heyyerp_api/procurement/cash.py:148` `cancel` | accounts=permission:fin.voucher | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/procurement/indents` | `apps/api/src/heyyerp_api/procurement/indents.py:227` `list_indents` | read_ctx (custom/auth dependency) | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/procurement/indents` | `apps/api/src/heyyerp_api/procurement/indents.py:263` `create_indent` | raise_indent=permission:indent.raise | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/procurement/indents/{indent_id}` | `apps/api/src/heyyerp_api/procurement/indents.py:255` `get_indent` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/procurement/indents/{indent_id}` | `apps/api/src/heyyerp_api/procurement/indents.py:287` `update_indent` | raise_indent=permission:indent.raise | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/procurement/indents/{indent_id}/cancel` | `apps/api/src/heyyerp_api/procurement/indents.py:324` `cancel_indent` | raise_indent=permission:indent.raise | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/procurement/indents/{indent_id}/submit` | `apps/api/src/heyyerp_api/procurement/indents.py:311` `submit_indent` | raise_indent=permission:indent.raise | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/procurement/late-supplies` | `apps/api/src/heyyerp_api/procurement/ratings.py:200` `late_supplies` | read=module:procurement | scope_clause read filter |
| `GET /api/v1/procurement/purchase-orders` | `apps/api/src/heyyerp_api/procurement/orders.py:410` `list_pos` | read=module:procurement | scope_clause read filter |
| `POST /api/v1/procurement/purchase-orders` | `apps/api/src/heyyerp_api/procurement/orders.py:491` `create_po` | write=permission:po.create | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/procurement/purchase-orders/{po_id}` | `apps/api/src/heyyerp_api/procurement/orders.py:457` `get_po` | read=module:procurement | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/procurement/purchase-orders/{po_id}` | `apps/api/src/heyyerp_api/procurement/orders.py:572` `update_po` | write=permission:po.create | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/procurement/purchase-orders/{po_id}/cancel` | `apps/api/src/heyyerp_api/procurement/orders.py:618` `cancel_po` | write=permission:po.create | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/procurement/purchase-orders/{po_id}/close` | `apps/api/src/heyyerp_api/procurement/orders.py:634` `close_po` | write=permission:po.create | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/procurement/purchase-orders/{po_id}/history` | `apps/api/src/heyyerp_api/procurement/orders.py:473` `history` | read=module:procurement | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/procurement/purchase-orders/{po_id}/receiving` | `apps/api/src/heyyerp_api/procurement/orders.py:465` `receiving_view` | read=module:procurement | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/procurement/purchase-orders/{po_id}/submit` | `apps/api/src/heyyerp_api/procurement/orders.py:587` `submit_po` | write=permission:po.create | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/procurement/purchase-orders/from-indents` | `apps/api/src/heyyerp_api/procurement/orders.py:499` `create_from_indents` | write=permission:po.create | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/procurement/purchase-orders/late-lines` | `apps/api/src/heyyerp_api/procurement/orders.py:439` `late_lines` | read=module:procurement | scope_clause read filter |
| `GET /api/v1/procurement/rfqs` | `apps/api/src/heyyerp_api/procurement/rfq.py:209` `list_rfqs` | read=module:procurement | scope_clause read filter |
| `POST /api/v1/procurement/rfqs` | `apps/api/src/heyyerp_api/procurement/rfq.py:244` `create_rfq` | write=permission:po.create | require_in_scope write/record target |
| `GET /api/v1/procurement/rfqs/{rfq_id}` | `apps/api/src/heyyerp_api/procurement/rfq.py:236` `get_rfq` | read=module:procurement | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/procurement/rfqs/{rfq_id}` | `apps/api/src/heyyerp_api/procurement/rfq.py:268` `update_rfq` | write=permission:po.create | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/procurement/rfqs/{rfq_id}/award` | `apps/api/src/heyyerp_api/procurement/orders.py:539` `award_rfq` | write=permission:po.create | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/procurement/rfqs/{rfq_id}/cancel` | `apps/api/src/heyyerp_api/procurement/rfq.py:310` `cancel_rfq` | write=permission:po.create | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/procurement/rfqs/{rfq_id}/comparison` | `apps/api/src/heyyerp_api/procurement/rfq.py:475` `comparison` | read=module:procurement | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/procurement/rfqs/{rfq_id}/quotes` | `apps/api/src/heyyerp_api/procurement/rfq.py:321` `record_quote` | write=permission:po.create | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/procurement/rfqs/{rfq_id}/send` | `apps/api/src/heyyerp_api/procurement/rfq.py:292` `send_rfq` | write=permission:po.create | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/procurement/rfqs/{rfq_id}/vendors` | `apps/api/src/heyyerp_api/procurement/rfq.py:282` `invite_vendors` | write=permission:po.create | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/procurement/vendor-ratings` | `apps/api/src/heyyerp_api/procurement/ratings.py:78` `vendor_ratings` | read=module:procurement | scope_clause read filter |
| `GET /api/v1/product/boms` | `apps/api/src/heyyerp_api/product/bom.py:197` `list_boms` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/product/boms` | `apps/api/src/heyyerp_api/product/bom.py:229` `create_bom` | manage=permission:bom.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/boms/{bom_id}` | `apps/api/src/heyyerp_api/product/bom.py:221` `get_bom` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/product/boms/{bom_id}/lines` | `apps/api/src/heyyerp_api/product/bom.py:257` `set_lines` | manage=permission:bom.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/product/boms/{bom_id}/revise` | `apps/api/src/heyyerp_api/product/bom.py:271` `revise_bom` | manage=permission:bom.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/product/boms/{bom_id}/submit` | `apps/api/src/heyyerp_api/product/bom.py:308` `submit_bom` | manage=permission:bom.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `DELETE /api/v1/product/customer-parts/{xref_id}` | `apps/api/src/heyyerp_api/product/items.py:414` `remove_part` | manage_parts=permission:customer.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/items` | `apps/api/src/heyyerp_api/product/items.py:112` `list_items` | read_ctx (custom/auth dependency); function guard: may_see_unit(unit_id): | may_see_unit record check |
| `POST /api/v1/product/items` | `apps/api/src/heyyerp_api/product/items.py:154` `create_item` | manage_items=permission:item.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/product/items/{item_id}` | `apps/api/src/heyyerp_api/product/items.py:149` `get_item` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/product/items/{item_id}` | `apps/api/src/heyyerp_api/product/items.py:174` `update_item` | manage_items=permission:item.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/product/items/{item_id}/customer-parts` | `apps/api/src/heyyerp_api/product/items.py:379` `list_parts` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/product/items/{item_id}/customer-parts` | `apps/api/src/heyyerp_api/product/items.py:387` `add_part` | manage_parts=permission:customer.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/items/{item_id}/effective-bom` | `apps/api/src/heyyerp_api/product/bom.py:351` `effective_bom` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/items/{item_id}/engineering-changes` | `apps/api/src/heyyerp_api/product/bom.py:368` `engineering_changes` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/items/{item_id}/policies` | `apps/api/src/heyyerp_api/product/items.py:227` `list_policies` | read_ctx (custom/auth dependency) | scope_clause read filter |
| `DELETE /api/v1/product/items/{item_id}/policies/{unit_id}` | `apps/api/src/heyyerp_api/product/items.py:273` `remove_policy` | manage_items=permission:item.manage | require_in_scope write/record target |
| `PUT /api/v1/product/items/{item_id}/policies/{unit_id}` | `apps/api/src/heyyerp_api/product/items.py:236` `set_policy` | manage_items=permission:item.manage | require_in_scope write/record target |
| `GET /api/v1/product/items/{item_id}/specs` | `apps/api/src/heyyerp_api/product/items.py:318` `list_specs` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `DELETE /api/v1/product/items/{item_id}/specs/{name}` | `apps/api/src/heyyerp_api/product/items.py:352` `remove_spec` | manage_items=permission:item.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/product/items/{item_id}/specs/{name}` | `apps/api/src/heyyerp_api/product/items.py:326` `set_spec` | manage_items=permission:item.manage | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/product/items/{item_id}/where-used` | `apps/api/src/heyyerp_api/product/bom.py:384` `where_used` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/routes` | `apps/api/src/heyyerp_api/product/routes.py:113` `list_routes` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/product/routes` | `apps/api/src/heyyerp_api/product/routes.py:142` `create_route` | manage=permission:route.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/routes/{route_id}` | `apps/api/src/heyyerp_api/product/routes.py:134` `get_route` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/product/routes/{route_id}/retire` | `apps/api/src/heyyerp_api/product/routes.py:186` `retire_route` | manage=permission:route.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/product/routes/{route_id}/revise` | `apps/api/src/heyyerp_api/product/routes.py:159` `revise_route` | manage=permission:route.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/product/routes/by-code/{code}` | `apps/api/src/heyyerp_api/product/routes.py:124` `active_route` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/public/approval-links/{token}` | `apps/api/src/heyyerp_api/workflow/links_api.py:49` `look` | link_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/public/approval-links/{token}/decide` | `apps/api/src/heyyerp_api/workflow/links_api.py:54` `decide` | link_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/quality/calibration/due` | `apps/api/src/heyyerp_api/quality/instruments.py:202` `calibration_alerts` | read=module:quality | scope_clause read filter |
| `GET /api/v1/quality/holds` | `apps/api/src/heyyerp_api/quality/holds.py:184` `list_holds` | read=module:quality | scope_clause read filter |
| `POST /api/v1/quality/holds` | `apps/api/src/heyyerp_api/quality/holds.py:167` `place_hold` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/quality/holds/{hold_id}` | `apps/api/src/heyyerp_api/quality/holds.py:210` `get_hold` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/holds/{hold_id}/release` | `apps/api/src/heyyerp_api/quality/holds.py:175` `release_hold` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/quality/inspections` | `apps/api/src/heyyerp_api/quality/inspections.py:360` `list_inspections` | read=module:quality | scope_clause read filter |
| `POST /api/v1/quality/inspections` | `apps/api/src/heyyerp_api/quality/inspections.py:316` `record_inspection` | manage=permission:qa.approve | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/quality/inspections/{inspection_id}` | `apps/api/src/heyyerp_api/quality/inspections.py:387` `get_inspection` | read=module:quality | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/quality/instruments` | `apps/api/src/heyyerp_api/quality/instruments.py:105` `list_instruments` | read=module:quality | scope_clause read filter |
| `POST /api/v1/quality/instruments` | `apps/api/src/heyyerp_api/quality/instruments.py:142` `create_instrument` | manage=permission:qa.approve | require_in_scope write/record target |
| `GET /api/v1/quality/instruments/{instrument_id}` | `apps/api/src/heyyerp_api/quality/instruments.py:134` `get_instrument` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/quality/instruments/{instrument_id}` | `apps/api/src/heyyerp_api/quality/instruments.py:161` `update_instrument` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/instruments/{instrument_id}/calibrations` | `apps/api/src/heyyerp_api/quality/instruments.py:178` `record_calibration` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/quality/ncrs` | `apps/api/src/heyyerp_api/quality/ncr.py:216` `list_ncrs` | read=module:quality | scope_clause read filter |
| `POST /api/v1/quality/ncrs` | `apps/api/src/heyyerp_api/quality/ncr.py:179` `raise_ncr` | manage=permission:ncr | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/quality/ncrs/{ncr_id}` | `apps/api/src/heyyerp_api/quality/ncr.py:243` `get_ncr` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/ncrs/{ncr_id}/cancel` | `apps/api/src/heyyerp_api/quality/ncr.py:360` `cancel_ncr` | manage=permission:ncr | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/ncrs/{ncr_id}/close` | `apps/api/src/heyyerp_api/quality/ncr.py:338` `close_ncr` | manage=permission:ncr | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/ncrs/{ncr_id}/disposition` | `apps/api/src/heyyerp_api/quality/ncr.py:295` `decide_disposition` | manage=permission:ncr | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `PATCH /api/v1/quality/ncrs/{ncr_id}/steps/{step_code}` | `apps/api/src/heyyerp_api/quality/ncr.py:251` `update_step` | manage=permission:ncr | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/quality/plans` | `apps/api/src/heyyerp_api/quality/inspections.py:152` `list_plans` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/plans` | `apps/api/src/heyyerp_api/quality/inspections.py:124` `create_plan` | manage=permission:qa.approve | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/quality/plans/{plan_id}` | `apps/api/src/heyyerp_api/quality/inspections.py:173` `get_plan` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/plans/{plan_id}/retire` | `apps/api/src/heyyerp_api/quality/inspections.py:181` `retire_plan` | manage=permission:qa.approve; function guard: may_see_unit(head["unit_id"])):; may_see_unit(found["unit_id"]): | may_see_unit record check |
| `GET /api/v1/quality/ppap` | `apps/api/src/heyyerp_api/quality/ppap.py:168` `listing` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/ppap` | `apps/api/src/heyyerp_api/quality/ppap.py:143` `create` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/quality/ppap/{ppap_id}` | `apps/api/src/heyyerp_api/quality/ppap.py:189` `get_one` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/ppap/{ppap_id}/decision` | `apps/api/src/heyyerp_api/quality/ppap.py:228` `decision` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/ppap/{ppap_id}/elements/{element_no}` | `apps/api/src/heyyerp_api/quality/ppap.py:194` `set_element` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/ppap/{ppap_id}/submit` | `apps/api/src/heyyerp_api/quality/ppap.py:211` `submit` | manage=permission:qa.approve | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/quality/queue` | `apps/api/src/heyyerp_api/quality/inspections.py:444` `qa_queue` | read=module:quality | scope_clause read filter |
| `GET /api/v1/quality/spc/characteristics` | `apps/api/src/heyyerp_api/quality/spc.py:190` `list_characteristics` | read=module:quality | scope_clause read filter |
| `POST /api/v1/quality/spc/characteristics` | `apps/api/src/heyyerp_api/quality/spc.py:169` `create_characteristic` | manage=permission:qa.approve | require_in_scope write/record target |
| `GET /api/v1/quality/spc/characteristics/{characteristic_id}/chart` | `apps/api/src/heyyerp_api/quality/spc.py:243` `chart` | read=module:quality | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/quality/spc/characteristics/{characteristic_id}/readings` | `apps/api/src/heyyerp_api/quality/spc.py:207` `add_readings` | manage=permission:qa.approve | require_in_scope write/record target |
| `POST /api/v1/quality/spc/readings/{subgroup_id}/exclude` | `apps/api/src/heyyerp_api/quality/spc.py:227` `exclude` | manage=permission:qa.approve; function guard: may_see_unit(row["unit_id"]): | may_see_unit record check |
| `GET /api/v1/ref/item-categories` | `apps/api/src/heyyerp_api/masters/reference.py:244` `list_categories` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/ref/item-categories` | `apps/api/src/heyyerp_api/masters/reference.py:256` `create_category` | manage_ref=permission:refdata.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/ref/item-categories/{category_id}` | `apps/api/src/heyyerp_api/masters/reference.py:272` `update_category` | manage_ref=permission:refdata.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/ref/payment-terms` | `apps/api/src/heyyerp_api/masters/reference.py:64` `list_payment_terms` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/ref/payment-terms` | `apps/api/src/heyyerp_api/masters/reference.py:76` `create_payment_term` | manage_ref=permission:refdata.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/ref/payment-terms/{term_id}` | `apps/api/src/heyyerp_api/masters/reference.py:93` `update_payment_term` | manage_ref=permission:refdata.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/ref/tax-codes` | `apps/api/src/heyyerp_api/masters/reference.py:148` `list_tax_codes` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/ref/tax-codes` | `apps/api/src/heyyerp_api/masters/reference.py:162` `create_tax_code` | manage_ref=permission:refdata.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PATCH /api/v1/ref/tax-codes/{tax_code_id}` | `apps/api/src/heyyerp_api/masters/reference.py:176` `update_tax_code` | manage_ref=permission:refdata.manage | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/ref/uom` | `apps/api/src/heyyerp_api/masters/reference.py:307` `list_uom` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/reports` | `apps/api/src/heyyerp_api/reports/api.py:101` `catalog` | read=module:reports | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/reports/{key}` | `apps/api/src/heyyerp_api/reports/api.py:107` `run` | read=module:reports | scope_clause read filter, require_in_scope write/record target |
| `GET /api/v1/sales/challans` | `apps/api/src/heyyerp_api/sales/challans.py:202` `list_challans` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/challans` | `apps/api/src/heyyerp_api/sales/challans.py:142` `issue_challan` | manage=permission:challan | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/sales/challans/{challan_id}` | `apps/api/src/heyyerp_api/sales/challans.py:232` `get_challan` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/challans/{challan_id}/return` | `apps/api/src/heyyerp_api/sales/challans.py:240` `return_goods` | manage=permission:challan | scope_clause read filter |
| `GET /api/v1/sales/customers/{customer_id}/credit` | `apps/api/src/heyyerp_api/sales/orders.py:463` `customer_credit` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/dispatches` | `apps/api/src/heyyerp_api/sales/dispatch.py:340` `list_dispatches` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/dispatches` | `apps/api/src/heyyerp_api/sales/dispatch.py:201` `create_dispatch` | manage=permission:sales.dispatch | scope_clause read filter |
| `GET /api/v1/sales/dispatches/{dispatch_id}` | `apps/api/src/heyyerp_api/sales/dispatch.py:365` `get_dispatch` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/dispatches/{dispatch_id}/cancel` | `apps/api/src/heyyerp_api/sales/dispatch.py:321` `cancel_dispatch` | manage=permission:sales.dispatch | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/dispatches/{dispatch_id}/dispatch` | `apps/api/src/heyyerp_api/sales/dispatch.py:259` `confirm_dispatch` | manage=permission:sales.dispatch | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/sales/dispatches/{dispatch_id}/invoice` | `apps/api/src/heyyerp_api/sales/invoices.py:123` `invoice_dispatch` | manage=permission:sales.dispatch | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/sales/dispatches/{dispatch_id}/packing-list` | `apps/api/src/heyyerp_api/sales/dispatch.py:399` `packing_list` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/dispatches/{dispatch_id}/trace` | `apps/api/src/heyyerp_api/sales/dispatch.py:429` `trace_dispatch` | read=module:sales | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/sales/dispatches/plan` | `apps/api/src/heyyerp_api/sales/dispatch.py:189` `plan_dispatch` | manage=permission:sales.dispatch | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/inter-unit-invoices` | `apps/api/src/heyyerp_api/sales/interunit.py:252` `list_invoices` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/inter-unit-invoices` | `apps/api/src/heyyerp_api/sales/interunit.py:185` `raise_invoice` | manage=permission:gst | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/sales/inter-unit-invoices/{invoice_id}` | `apps/api/src/heyyerp_api/sales/interunit.py:275` `get_invoice` | read=module:sales | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/cancel` | `apps/api/src/heyyerp_api/sales/interunit.py:297` `cancel_invoice` | manage=permission:gst | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/sales/inter-unit-invoices/{invoice_id}/einvoice` | `apps/api/src/heyyerp_api/gsp/api.py:376` `get_inter_unit_einvoice` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb` | `apps/api/src/heyyerp_api/gsp/api.py:415` `raise_inter_unit_ewb` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb/cancel` | `apps/api/src/heyyerp_api/gsp/api.py:440` `cancel_inter_unit_ewb` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/ewb/vehicle` | `apps/api/src/heyyerp_api/gsp/api.py:429` `change_inter_unit_vehicle` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/gst-reference` | `apps/api/src/heyyerp_api/sales/interunit.py:321` `record_gst_reference` | manage=permission:gst | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/irn` | `apps/api/src/heyyerp_api/gsp/api.py:382` `raise_inter_unit_irn` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/inter-unit-invoices/{invoice_id}/irn/cancel` | `apps/api/src/heyyerp_api/gsp/api.py:397` `cancel_inter_unit_irn` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/inter-unit-invoices/pending` | `apps/api/src/heyyerp_api/sales/interunit.py:238` `pending_transfers` | read=module:sales | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `GET /api/v1/sales/invoices` | `apps/api/src/heyyerp_api/sales/invoices.py:195` `list_invoices` | read=module:sales | scope_clause read filter |
| `GET /api/v1/sales/invoices/{invoice_id}` | `apps/api/src/heyyerp_api/sales/invoices.py:221` `get_invoice` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/invoices/{invoice_id}/cancel` | `apps/api/src/heyyerp_api/sales/invoices.py:244` `cancel_invoice` | manage=permission:sales.dispatch | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/invoices/{invoice_id}/einvoice` | `apps/api/src/heyyerp_api/gsp/api.py:174` `get_einvoice` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/invoices/{invoice_id}/ewb` | `apps/api/src/heyyerp_api/gsp/api.py:217` `raise_ewb` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/invoices/{invoice_id}/ewb/cancel` | `apps/api/src/heyyerp_api/gsp/api.py:243` `cancel_ewb` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/invoices/{invoice_id}/ewb/vehicle` | `apps/api/src/heyyerp_api/gsp/api.py:231` `change_vehicle` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/invoices/{invoice_id}/gst-reference` | `apps/api/src/heyyerp_api/sales/invoices.py:273` `record_gst_reference` | gst=permission:gst | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/invoices/{invoice_id}/irn` | `apps/api/src/heyyerp_api/gsp/api.py:180` `raise_irn` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/invoices/{invoice_id}/irn/cancel` | `apps/api/src/heyyerp_api/gsp/api.py:200` `cancel_irn` | acting (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/invoices/{invoice_id}/pdf` | `apps/api/src/heyyerp_api/sales/invoice_print.py:233` `invoice_pdf` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/mailbox/check` | `apps/api/src/heyyerp_api/sales/mailbox.py:270` `check_now` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/mailbox/messages` | `apps/api/src/heyyerp_api/sales/mailbox.py:259` `list_messages` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `DELETE /api/v1/sales/mailbox/senders` | `apps/api/src/heyyerp_api/sales/mailbox.py:248` `remove_sender` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/mailbox/senders` | `apps/api/src/heyyerp_api/sales/mailbox.py:225` `list_senders` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/sales/mailbox/senders` | `apps/api/src/heyyerp_api/sales/mailbox.py:230` `set_sender` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/orders` | `apps/api/src/heyyerp_api/sales/orders.py:328` `list_orders` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/orders` | `apps/api/src/heyyerp_api/sales/orders.py:319` `post_order` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/orders/{so_id}` | `apps/api/src/heyyerp_api/sales/orders.py:353` `get_order` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/orders/{so_id}/cancel` | `apps/api/src/heyyerp_api/sales/orders.py:377` `cancel_order` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/orders/{so_id}/close` | `apps/api/src/heyyerp_api/sales/orders.py:388` `close_order` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `PUT /api/v1/sales/orders/{so_id}/lines/{so_line_id}/schedule` | `apps/api/src/heyyerp_api/sales/orders.py:404` `set_schedule` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/prices` | `apps/api/src/heyyerp_api/sales/pricing.py:108` `list_prices` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/prices` | `apps/api/src/heyyerp_api/sales/pricing.py:69` `add_price` | manage=permission:sales.quote | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/prices/effective` | `apps/api/src/heyyerp_api/sales/pricing.py:129` `effective_price` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/quotes` | `apps/api/src/heyyerp_api/sales/quotes.py:205` `list_quotes` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/quotes` | `apps/api/src/heyyerp_api/sales/quotes.py:153` `create_quote` | quote_permission=permission:sales.quote; function guard: may_see_unit(body.unit_id): | may_see_unit record check |
| `GET /api/v1/sales/quotes/{quote_id}` | `apps/api/src/heyyerp_api/sales/quotes.py:231` `get_quote` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/quotes/{quote_id}/accept` | `apps/api/src/heyyerp_api/sales/quotes.py:256` `accept_quote` | quote_permission=permission:sales.quote | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/quotes/{quote_id}/convert` | `apps/api/src/heyyerp_api/sales/quotes.py:270` `convert_quote` | order_permission=permission:sales.order | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/sales/quotes/{quote_id}/reject` | `apps/api/src/heyyerp_api/sales/quotes.py:261` `reject_quote` | quote_permission=permission:sales.quote | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/quotes/{quote_id}/send` | `apps/api/src/heyyerp_api/sales/quotes.py:251` `send_quote` | quote_permission=permission:sales.quote | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/schedule-imports` | `apps/api/src/heyyerp_api/sales/imports.py:309` `list_imports` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/schedule-imports` | `apps/api/src/heyyerp_api/sales/imports.py:295` `upload` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/schedule-imports/{import_id}` | `apps/api/src/heyyerp_api/sales/imports.py:335` `get_import` | read=module:sales | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/schedule-imports/{import_id}/apply` | `apps/api/src/heyyerp_api/sales/imports.py:354` `apply_import` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/schedule-imports/{import_id}/discard` | `apps/api/src/heyyerp_api/sales/imports.py:393` `discard_import` | manage=permission:sales.order | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/sales/scrap-sales` | `apps/api/src/heyyerp_api/sales/scrap.py:191` `list_scrap_sales` | read=module:sales | scope_clause read filter |
| `POST /api/v1/sales/scrap-sales` | `apps/api/src/heyyerp_api/sales/scrap.py:104` `draft_scrap_sale` | manage=permission:scrap.sale; function guard: may_see_unit(body.unit_id): | may_see_unit record check |
| `GET /api/v1/sales/scrap-sales/{scrap_id}` | `apps/api/src/heyyerp_api/sales/scrap.py:213` `get_scrap_sale` | read=module:sales | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/sales/scrap-sales/{scrap_id}/cancel` | `apps/api/src/heyyerp_api/sales/scrap.py:143` `cancel_scrap_sale` | manage=permission:scrap.sale | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `POST /api/v1/sales/scrap-sales/{scrap_id}/invoice` | `apps/api/src/heyyerp_api/sales/scrap.py:154` `invoice_scrap_sale` | manage=permission:scrap.sale | unit data touched; direct scope helper not detected in handler (follow called query/helper/RLS) |
| `POST /api/v1/sales/scrap-sales/{scrap_id}/submit` | `apps/api/src/heyyerp_api/sales/scrap.py:130` `submit_scrap_sale` | manage=permission:scrap.sale | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/settings` | `apps/api/src/heyyerp_api/business_rules/api.py:42` `list_rules` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |
| `GET /api/v1/settings/{key}` | `apps/api/src/heyyerp_api/business_rules/api.py:47` `get_rule` | read_ctx (custom/auth dependency) | no direct unit-scope marker in handler (tenant RLS/helper still may apply) |

**Accounting:** 487 operations matched to backend source handlers. This source audit identifies dependencies but is not a role-by-role HTTP 403 test; no write endpoint was called.


## Stage 13 — Shared schema contract comparison

### Method and limits

Compared the currently running API's read-only GET /api/v1/openapi.json component schemas against the updated frontend's bundled generated contract at src/api/openapi.json and src/api/schema.d.ts. A component was compared by schema name, top-level properties, and required-property sets. This is a structural contract comparison, not a recursive validation of every constraint, example, format, nullable rule, discriminator, or runtime payload. It does not prove that a live business endpoint returned those fields. The live API's OpenAPI is the backend contract evidence; frontend generated files are the frontend's checked-in type/spec evidence.

### Coverage summary

- Live API schemas: **531**
- Frontend-bundled schemas: **458**
- Shared names compared: **451**
- Live-only schema names: **80**
- Frontend-only schema names: **7**
- Shared names with top-level property or required-set differences: **17**
- Endpoint/path/method comparison remains **487/487** live operations matched to backend source handlers in Stage 12.

Schema-name additions and removals do not by themselves prove a missing feature: some are newly introduced endpoints, page wrappers, aliases, or operation-specific request/response shapes. They are listed as contract drift candidates requiring caller-level interpretation.

### Shared schema shape differences

| Schema | Live API difference versus frontend bundle | Direction / likely effect | Evidence |
|---|---|---|---|
| AssetOut | proposed_sale_value, sale_approval_id, sale_approval_status added and required by live schema | Existing asset details may omit the new sale approval context in FE types/rendering | Live OAS vs FE components.schemas.AssetOut; source feature is asset sale approval, Stage 1 new finance/admin operation inventory |
| BatchOut, BatchSummary | t90_minutes, specific_gravity added and required | FE batch views/types may not display new compound quality characteristics | Live OAS vs FE schema |
| CompoundIn, CompoundPatch | Optional t90_min, t90_max, sg_min, sg_max added | FE create/edit forms cannot expose current backend compound specification fields | Live OAS vs FE schema; production/quality characteristic surfaces |
| CompoundOut | Same four fields added and required | FE detail/summary contract is stale for compound specs | Live OAS vs FE schema |
| InterUnitIn | Optional tax_code_id, item_tax_codes added | Inter-unit invoice create form may not support explicit tax code mapping; verify implementation against invoice rules before treating as required | Live OAS vs FE schema; sales.tsx inter-unit views |
| InterUnitOut | irn_status, lines added and required | FE detail may omit e-invoice status/line breakdown for inter-unit invoices | Live OAS vs FE schema |
| MachineIn, MachinePatch | Optional ideal_cycle_seconds added | Frontend machine forms may not configure the standard cycle input used for new production/OEE capability | Live OAS vs FE schema |
| MachineOut | ideal_cycle_seconds added and required | Frontend machine detail/list type does not describe the live response field | Live OAS vs FE schema |
| MouldIn, MouldPatch | Optional cycle_seconds, cavities added | Frontend mould forms cannot configure cycle/cavity details | Live OAS vs FE schema |
| MouldOut | cycle_seconds, cavities added and required | Frontend mould detail type is stale | Live OAS vs FE schema |
| OeeRow | oee, shifts_with_standard added and required | New OEE response values are not represented in the old generated frontend contract; any OEE display should be checked for untyped handling | Live OAS vs FE schema; new manufacturing OEE operation |
| QaIn | Optional t90_minutes, specific_gravity added | QA input form may lack lab values now supported by API; verify model-specific measurement workflow before implementation | Live OAS vs FE schema |
| heyyerp_api__inventory__issues__LineIn | Live request schema adds optional nullable lot_id; frontend generated schema lacks it | Direct typed issue-form payload cannot express a selected lot using generated API type; current screen does construct/send the property through a custom object when permitted | Backend apps/api/src/heyyerp_api/inventory/issues.py:45-49; FE schema src/api/schema.d.ts:14265-14273; FE caller src/modules/inventory.tsx:127. This is generated-type drift, and the app has a custom integration path, not proof the request fails. |

Required fields added to output schemas may be safely ignored by JSON clients, but stale generated types reduce type safety and hide available behavior. Added optional request fields are functional capability gaps only where the corresponding UI flow is intended to use them; these require targeted feature-level checks, not blind API mirroring.

### Live-only and frontend-only schema names

There are **80 live-only schema component names**. They include schemas for additions already catalogued in Stage 1 and endpoint batches—custom role administration, AI/read-document, vendor ratings and late lines, purchasing returns, tax/e-invoice, PPAP/SPC, attendance punches, terminal provisioning, customer portal, mailboxes, barcode scan and MRP—as well as pagination wrappers and operation-local model names. Their existence supports backend capability, not frontend support. The endpoint batches record whether there is a frontend caller; each live-only schema must be interpreted through its operation/caller, not counted as 80 independent missing features.

There are **7 frontend-only schema component names**: AgeingRow, ApplyIn, DecisionIn, heyyerp_api__admin__users__RoleOut, LateLine, ReturnOut, and RoleIn. Their named API operations are absent or renamed in the live contract, while some concepts have replacement schemas/endpoints. This is generated-contract residue unless a current frontend caller still references it. The endpoint mapping is the authority for whether any request path is actually sent. Do not delete these generated definitions without regenerating and checking source callers.

### Attachment request enum drift — confirmed

- Backend source defines EntityType = Literal["kaizen", "breakdown", "ppap_element"] at apps/api/src/heyyerp_api/hr/attachments.py:25, and the request model uses it at lines 32–37.
- Frontend generated AttachmentIn.entity_type at src/api/schema.d.ts:6632-6637 allows only "kaizen" | "breakdown".
- Consequence: a typed frontend caller cannot express attachment uploads for PPAP elements even though the backend supports them. The attachments endpoint has no supported PPAP attachment UI integration in the endpoint inventory; treat this as a confirmed contract/UI feature gap to add only if PPAP evidence attachment is required by the BRD or confirmed by Deepak.

### Interpretation

The contract drift shows the frontend's bundled OpenAPI/type snapshot is behind the currently running API. This is **verified structural drift**. It does not automatically establish defects in server behavior or prove that generic/untyped forms cannot send the newer fields. Each request-side delta is mapped to the relevant page in the endpoint batches and must be reconciled in the roadmap. Response-side new fields can remain unused where the UI does not need them, but generated types should be refreshed as part of a deliberate compatibility update.

### Verification boundary

No POST/PUT/PATCH/DELETE requests were made. No live business endpoint response body was inspected in this batch. Authenticated /api/v1/me, role records, user plant assignments, and role-specific GET payloads remain unverified using a real session. No tests were run.


## Stage 14 — Action visibility and workflow state comparison

### Shared action framework

- Generic list/create visibility checks: src/kit/Resource.tsx:168-170. Create links require both an allowed route and the declared permission.
- Generic record actions: src/kit/Resource.tsx:342-344 returns no control when its permission/anyPermission is absent or the record-state predicate is false. Mutations are issued only after user confirmation/dialog interaction, then query caches are invalidated (same file around lines 308-340).
- Schema-driven forms derive fields and request contracts from the bundled spec, with module pages adding overrides and client-side validators (src/kit/SchemaForm.tsx and module callers). A frontend permission check is presentation-level; backend dependencies are still authoritative.
- Resource row navigation is checked with canOpen before rendering a link (Resource.tsx:218-226). Shared action configuration therefore covers most generic CRUD and state transitions, but hand-written module controls need separate review.

### Approval decision eligibility — confirmed user-facing mismatch; backend remains secure by source

- Frontend approval detail renders Approve/Reject for any pending approval the user is permitted to view (src/modules/approvals.tsx:219-230). The action gate checks pending state and requires a note for rejection, but it does not evaluate current actor eligibility.
- Backend decision logic checks pending status and optimistic step number; enforces plant_allows; blocks the original submitter; checks current user or delegated approver; and only permits an otherwise unmatched actor with approval.override (apps/api/src/heyyerp_api/workflow/engine.py:260-291). This is source evidence of server-side enforcement; it is not a live 403 test.
- The detail response does not currently provide submitted_by user ID or an explicit can_decide/reason field: ApprovalSummary contains submitted_by_name only (apps/api/src/heyyerp_api/workflow/api.py:48-62), and StepOut exposes role/state/decision but not assigned user ID (lines 64-73). Therefore the frontend cannot reliably hide the buttons for submitter, direct user-assignee, delegated approver, or override actor from the response it receives. A role-only client guess would be wrong for user-assigned steps and delegation.
- Result: **partially integrated**. UI explains the server checks eligibility (approvals.tsx:221-222); backend source provides the guard. The controls are misleading for non-eligible viewers and the rejected mutation is avoidable. Correct button visibility needs a backend read-contract addition such as can_decide plus a reason, or equivalent authoritative eligibility data; this is a backend/API dependency, followed by a frontend change. Do not weaken backend guards.
- Separate bulk-approve endpoint is present in live API but absent from FE contract/UI. Backend operation’s own per-approval handling must be checked before any user-facing batch UI; it must not be assumed equivalent to normal inbox eligibility. (Endpoint batches 1 and Stage 1).

### Other workflow/action observations

- Generic ActionButton state predicates are explicit and visible in each page config; examples: submit DRAFT indent, edit/cancel only owner draft/allowed statuses, create PO only once indent approved (src/modules/procurement.tsx:45-48, 94-115); quote send/accept/reject/convert predicates (src/modules/sales.tsx:265-268); dispatch confirm/invoice/cancel predicates (sales.tsx:330-332); quality hold release and NCR prerequisites (src/modules/quality.tsx:343-374).
- Several complex actions have custom components, e.g. approval, QA release decision, shift entry and receipt allocation. Their predicates are not globally enforced by the generic framework and require matching endpoint-level source review. The endpoint batches identify these caller differences.
- Frontend action permission codes are not a standalone complete role policy: actual user grants come from /me and custom role configuration, while backend code checks module grants, permission grants, ownership, state, assignment, and plant scope. This means a visible control can still receive a legitimate 403/404/409 due to record-specific rules or stale state. Do not label such responses an authorization defect without a live request and account context.
- No write action was exercised. No request was made to an approval decision or any other write endpoint.

### State / concurrency handling evidence and remaining gap

- Approval decision sends the step observed by the user and an idempotency key; backend returns conflict when state/current step moved (src/modules/approvals.tsx:129-140, 154-168; backend workflow/engine.py:260-268). FE handles 409 by refetching and asking the user to review again (approvals.tsx around 173-190). This is a source-verified stale-decision recovery path, not live-tested.
- Shared ActionButton supports idempotency keys only where configured; each action’s caller configuration should be reviewed for high-impact mutations. Endpoint paths are mapped in Stages 4-10, but full runtime idempotency behavior cannot be claimed from UI code alone.
- Deletion is not available as a generic dashboard action in this frontend candidate; domain-specific cancellation/retirement/deactivation flows are action-specific and should not be equated with hard deletion.

### Status

Source review confirms generic permission/state predicates and server-side approval guards, while exact role-specific action outcomes and 403/404 behavior remain unverified without authenticated role sessions. The approval action-visibility issue and required API dependency are included in the prioritized mismatch register in Stage 18.


## Stage 15 — New backend capability to frontend feature classification

This section consolidates the 64 live operations not present in the frontend's 423-operation bundled contract. The endpoint tables in Stages 4–10 remain the per-operation ledger and carry the method, route, schemas, frontend caller scan and status. The classifications below distinguish a user-facing missing screen from integrations that may intentionally belong to another client or infrastructure.

| Capability group | Live operation count | Current frontend evidence | Classification / follow-up |
|---|---:|---|---|
| Role catalog management (create/get/update custom roles, modules and permissions catalogs) | 5 | Existing admin page lists/searches/compares roles; no custom-role create/edit or permission grant matrix caller | Confirmed frontend management gap for the new backend role APIs. Existing custom role functionality should be added only within ADMIN-only grants and backend validation. |
| User onboarding and credential management (invite, shop-floor user, reset password) | 3 | Existing Users & Access can list/edit/assign roles/plants/deactivate, but no caller for these new endpoints | Confirmed UI/API integration gap. Ask Deepak to confirm intended onboarding flow, invite expiry/acceptance and reset security UX. |
| Admin terminal provisioning and customer-portal user management | 6 | No caller found; current frontend route inventory has no terminal or portal-user management page | UI gap if these are ERP admin workflows. Portal user management is distinct from the customer-facing portal app. Confirm actor/permissions and tenant behavior. |
| Approval bulk decision | 1 | No caller found; existing single-approval page does individual decisions | Optional workflow efficiency feature, not a BRD-mandated replacement. Must preserve per-item approver, self-approval, delegation and plant checks; backend per-item outcomes need product confirmation. |
| Inventory ageing, count scanning, purchase returns / debit notes | 6 | No caller found for the added routes. Existing inventory counts and stock pages cover non-scan workflows; no purchase-return route shown in page inventory | Functional gap for scan count and supplier return/debit-note workflows if required by purchasing process. Confirm data model, allocation/credit semantics, and role/permission with Deepak. |
| Barcode scan and label generation | 2 | No caller found for generic scan/label APIs; existing pages may display lot/barcode identifiers, but no scan or print action maps to these endpoints | Likely device/warehouse workflow integration; classify as frontend gap pending intended scanner/label hardware and printable template requirements. |
| Procurement cash purchases, late supplies, vendor ratings | 6 | No callers found; existing procurement covers indent/RFQ/PO/GRN/bills | New procurement UI gap. Verify cash-purchase eligibility/limits and rating formula/measurement windows before designing. |
| Manufacturing MRP and voice shift-entry draft | 3 | No callers found for MRP plan/indent generation or voice draft; existing work order, board, batch and manual shift-entry screens are separate | MRP planner is an ERP screen gap; voice draft may be a shop-floor UX/integration, but still needs a review/confirmation screen before a write. Confirm expected role and workflow. |
| Quality PPAP and SPC | 11 | Existing Quality pages cover queue/inspections/holds/NCR/plans/instruments; no PPAP/SPC caller or route | Confirmed new quality feature gap. Attachments now support ppap_element, yet no FE typed enum or attachment UI. Add PPAP/SPC after source-of-truth requirements and acceptance states are confirmed. |
| Customer-facing portal read-only schedules, dispatches, invoices/PDF, portal identity | 5 | No portal page or caller in the ERP frontend route map | Do not automatically add to the employee ERP UI: likely a separate customer-facing application. Confirm whether the current updated frontend is expected to host a distinct portal shell. |
| Inter-unit e-invoice / e-way bill extensions | 6 | Existing sales UI has regular invoice e-invoice/EWB actions. No caller for inter-unit invoice e-invoice/EWB operations | Existing feature is only partially equivalent. Add these operations to inter-unit invoice details after confirming tax registration and unit-to-unit workflow. |
| Voucher export and asset-sale approval | 2 | Existing finance exports/reporting and fixed asset screens do not call the new voucher export or sale approval endpoint | Finance UI gap. Add only after export formats/account mapping and sale approval routing/status fields are confirmed. |
| HR attendance punch-log | 1 | No punch-log caller; HR has attendance reports/records and shift-entry functionality | Could be machine/terminal ingest rather than manual HR form. Need Deepak to confirm which client owns it and how duplicate/device punches are handled. |
| AI ask and document extraction | 2 | No caller in ERP frontend | Backend capability exists, but availability, data-scope policy, allowed document types, retention, and UX are unverified. Do not imply AI is operational without those product/security details. |
| Sales mailbox integration | 5 | Sales orders/quotes/import screens exist, but no sender/message/check caller | Missing mailbox configuration/processing UI if intended for this app. Confirm mailbox provider, permissions, status/error handling and whether mailbox jobs are enabled. |
| **Total** | **64** |  | Sum matches the live API delta; some endpoints are integration/internal or belong in a separate portal, so 64 does not mean 64 new ERP pages. |

### Existing features that must not be marked missing

- All 423 method/path pairs in the frontend's bundled OpenAPI are present in the live OpenAPI. The endpoint rows also find existing callers for these operations, including generic-resource calls and some typed helper calls.
- Existing regular sales invoice e-invoice/EWB does not satisfy the separate inter-unit-invoice routes.
- Existing HR attendance screens do not establish punch-log integration.
- Existing count/issue/stock pages do not establish barcode scanning or label printing.
- Existing user role selection from GET /admin/roles does not establish a custom-role editor.
- Existing approval detail/actions do not establish bulk approve.

### Feature ownership questions

Portal, terminal, punch-log, barcode label/scan, mailbox, voice-draft, and AI operations could be intended for non-ERP clients or integrations. They are recorded as unsupported in the inspected frontend candidate, but their destination application cannot be inferred from the API alone.


## Stage 16 — Tenant isolation, plant scope, route inventory and verification coverage

### Tenant isolation: source-verified design

- The API does not trust a raw client tenant header. Authenticated middleware validates the sign-in session and required organization, resolves the configured organization-to-tenant mapping, loads the ERP profile, then sets trusted request tenant context (apps/api/src/heyyerp_api/security.py:4-6, 118-123, 126-168, 224-236).
- Tenant-owned API sessions require that trusted context and set transaction-local PostgreSQL app.tenant_id before queries (apps/api/src/heyyerp_api/db.py:44-70).
- Baseline migration defines erp.current_tenant_id() and enables tenant row-level security policies with USING and WITH CHECK on tenant tables (apps/api/migrations/sql/0001_baseline.sql:1844-1874).
- This is source evidence for tenant isolation architecture. It does not prove every endpoint uses the tenant session or that the live database has all policies installed; live cross-tenant requests were not attempted, and no tenant data was read.
- Current settings map the required organization slug through configuration, but no .env/config values were inspected. Therefore exact live tenant mapping and whether multiple ERP tenants are operationally configured are **not verified**. The source architecture supports multiple tenant IDs if each approved organization mapping and database tenant exists; actual multi-company operations are not verified.
- Frontend receives tenant identity only through its authenticated /me response and does not select/send an arbitrary tenant. The inspected session stores plant selection per user, not tenant. Authenticated /me payload was not obtained in this audit.

### Plant-scope invariant and frontend behavior

- Backend Profile declares unit_ids as None meaning all plants; may_see_unit allows any unit only for None (security.py:40-66). Profile loading converts an empty user_unit_scope query to None (security.py:153-168). /api/v1/me serializes that as all_plants=true and unit_ids=[] (apps/api/src/heyyerp_api/api/me.py:19-20, 38-39).
- Admin user create/update models require either all_plants=true with no unit IDs or all_plants=false with a nonempty unit list (apps/api/src/heyyerp_api/admin/users.py:43-49, 59-67; scope persistence lines 98-106, 182-185). Thus the supported data model does not define “zero assigned plants” as deny-all; an empty scope-row set means unrestricted all plants. It is important not to describe an empty list as no access. An inactive-user/plant distinction is separate.
- Frontend filters active plants by all_plants or the returned unit_ids; stored plant choices are validated against current assigned active units; changed scope resets list pagination and uses unit_id only for operations whose OpenAPI declares it (src/app/session.tsx:54-60, 70-101, 118-139; src/kit/Resource.tsx:45-80).
- The top-bar display differentiates all plants, all assigned plants, a selected plant, no active units, and plant-list errors. Source is present; exact live user assignments, unit list and response behavior remain not verified.
- Each API operation’s Stage 12 scope note marks direct handler filters or record checks where found. Missing a direct marker is explicitly not treated as missing enforcement; downstream shared query, RLS, and service helper analysis is required. A complete 487-operation runtime plant-isolation test is out of scope under read-only restrictions.

### Frontend route/page inventory cross-check

The production TSX source has **187 literal path-valued Route declarations, 1 computed module Route declaration, and 14 index declarations** (not including test files). This corrects the early Stage 11 shorthand that described 187 explicit plus 14 index routes without separating the one computed declaration. App.tsx also creates computed wildcard routes from the MODULES list and NAV upcoming list; their resolved destinations are included below by family. This is a source inventory, not an authenticated role-by-role browser test.

| Source file | Declared child path tokens (relative paths retain their parent module prefix) |
|---|---|
| src/App.tsx | /sign-in, /sign-up, /forgot-password, /reset-password, /verified, /two-factor, /setup-2fa, /accept-invitation/:id, /no-access, /approve/:token, notifications, computed MODULES wildcard (16 module prefixes), home legacy redirect, * not-found |
| src/modules/admin.tsx | *, users, users/new, users/:id, roles, approval-rules, approval-rules/new, approval-rules/:id, settings, audit-log, jobs, :key (settings subroute) |
| src/modules/approvals.tsx | delegations, :id |
| src/modules/engineering.tsx | items, items/new, items/:id, boms, boms/new, boms/:id, routes, routes/new, routes/:id |
| src/modules/finance.tsx | bills, bills/new, bills/:id, payments, payments/:id, receipts, receipts/new, receipts/:id, receivables, receivables/:id/statement, journals, journals/new, journals/:id, accounts, accounts/:id, periods, assets, assets/new, assets/:id, depreciation-runs/:id, tds, statements, returns/:id |
| src/modules/inventory.tsx | stock, lots/:id, grns, grns/:id, issues, issues/new, issues/:id, transfers, transfers/new, transfers/:id, counts, counts/new, counts/:id, reservations, reports |
| src/modules/manufacturing.tsx | board, work-orders, work-orders/new, work-orders/:id, lots, lots/new, lots/:id, batches, batches/new, batches/:id, compounds, compounds/new, compounds/:id, machines, machines/new, machines/:id, moulds, moulds/:id, shift-entries, shift-entries/new, reports |
| src/modules/masters.tsx | plants, plants/new, plants/:id, departments, departments/new, departments/:id, stores, stores/new, stores/:id, customers, customers/new, customers/:id, vendors, vendors/new, vendors/:id, reference, reference/tax-codes, reference/categories, reference/uom |
| src/modules/people.tsx | pm, pm/new, pm/:id, breakdowns, breakdowns/new, breakdowns/:id, moulds, reliability; self-service leave, leaves/:id, appraisals, appraisals/:id; HR employee, leave, attendance, appraisal, calendar, leave-type paths; Kaizen new and :id paths |
| src/modules/procurement.tsx | indents, my-indents, indents/new, indents/:id, rfqs, rfqs/new, rfqs/:id, purchase-orders, purchase-orders/new, purchase-orders/:id, late |
| src/modules/quality.tsx | queue, inspections, inspections/:id, holds, holds/:id, ncrs, ncrs/new, ncrs/:id, plans, plans/new, plans/:id, instruments, instruments/new, instruments/:id |
| src/modules/sales.tsx | orders, orders/new, orders/:id, quotes, quotes/new, quotes/:id, prices, dispatches, dispatches/:id, dispatches/:id/packing-list, invoices, invoices/:id, challans, challans/new, challans/:id, schedule-imports, schedule-imports/new, schedule-imports/:id, scrap-sales, scrap-sales/new, scrap-sales/:id, inter-unit, inter-unit/:id |

Evidence locations for the grouped path inventory: App.tsx:85-111; admin.tsx:484-498 and 773; approvals.tsx:442-443; engineering.tsx:176-184; finance.tsx:329-351 and 412; inventory.tsx:399-413; manufacturing.tsx:501-522; masters.tsx:222-240; people.tsx:155-162, 287-290, 508-518, 624-625; procurement.tsx:443-455; quality.tsx:422-435; sales.tsx:883-904. The 14 index declarations are represented by each module's module-index page and the root dashboard.

### Role-specific support conclusion

- The frontend derives the current role, permission list, module list and plant scope from authenticated /me (src/app/session.tsx; auth flow src/auth/AuthPages.tsx:80-103). Sidebar filtering uses the same role/module/permission-aware route registry as deep links (src/app/nav.ts:79-89; src/app/routeAccess.ts:22-121).
- The ten operational roles requested for dashboard comparison plus ADMIN and MD are represented by BRD role codes and mock fixtures, with shared module screens and role-filtered nav. Synthetic role fixture presence is not actual login-account availability.
- Operator and QA landing behavior has dedicated mocked regression tests. Other role-specific landing screens primarily render the same HomePage with data/quick actions filtered by current modules/permissions; source does not establish ten distinct authenticated runtime dashboards.
- Source-level responsive support exists via navigation drawer/sidebar breakpoints, responsive grids/tables, focus styles and reduced-motion rules (src/styles.css:45, 99-129, 266-334, 377-390, 460; AppShell.tsx shared navigation). Actual visual behavior at viewport sizes was not browser-tested.
- Error/loading/empty handling exists in shared Resource and dashboard components; source does not establish every bespoke detail/form has all four states. This requires per-feature UI review and role-session visual tests.

### Frontend test evidence inventory (not executed)

The candidate contains **29 test files** under src/test, with suites for contract alignment, access/role route guards, Operator/QA landing, Approvals, plant scope, dashboard states, user access, form payloads, finance, procurement, inventory, manufacturing, quality workflows, HR/work queues, auth, and smoke behavior. The tests are mock/session based. The existing contract.test.ts checks the frontend's own bundled OpenAPI against frontend callers; it does not fetch or compare the live API OpenAPI. No tests were run because the task prohibits running tests and the shared DB must not be touched. Test names and fixtures do not prove role accounts are provisioned.


## Stage 17 — Chronological Git change ledger

Range inspected: e055814e4367c9c69a5b5e1421ff2109175089b9..4a41d67c37d51ebf677303738c00a2ba5f9ebb22, 23 commits, chronological order. Git records author as orynthLab for these commits; the repository’s recorded identity is not independently proof of a person’s real-world identity. All author and committer timestamps below include the stored +05:30 offset. File lists use A=added, M=modified, D=deleted. No D status appeared in this range. Commit subject and changed source/tests/migration files were used to summarize purpose. Documentation-only commits are called out.

| Commit / author time | Subject and diff-supported purpose | Changed files (A/M) |
|---|---|---|
| 18903401b2463639a36577eb2cf9546904f66456 — 2026-11-28 00:11:26 +05:30 (committer same) | Adds custom/editable roles and permission-sensitive MFA; seeds preserve admin changes. | A: apps/api/src/heyyerp_api/admin/roles.py, apps/api/tests/test_roles.py. M: apps/api/src/heyyerp_api/admin/users.py, api/router.py, masters/org.py, rbac/catalog.py, rbac/seed.py, security.py, workflow/links.py, workflow/rules.py, tests/snapshots/routes.json, tests/test_hr.py, docs/FRONTEND_BACKEND_GUIDE.md, docs/PROJECT_ROADMAP.md. |
| 14253af2d5e3d913d0c14da924eac7d77410eede — 2026-11-28 00:16:34 +05:30 | Adds plant-scope protections across approval submission, inbox, decisions, notification, delegation and link flows. | A: apps/api/tests/test_approval_plant_scope.py. M: finance/bills.py, hr/appraisals.py, hr/kaizen.py, hr/leave.py, inventory/counts.py, notify/jobs.py, procurement/indents.py, procurement/orders.py, sales/scrap.py, workflow/engine.py, workflow/links.py, workflow/registry.py, tests/test_approval_plant_scope.py, docs/FRONTEND_BACKEND_GUIDE.md, docs/PROJECT_ROADMAP.md. |
| d2a22b59878496a612dfcdfac5513cbb606e2405 — 2026-11-28 10:55:19 +05:30 | Adds Argon2id password handling, five-failure lockout, sign-in/out auditing and protected internal Auth routes. | A: apps/auth/src/audit.ts, guard.ts, internal.ts, password.ts, apps/auth/test/security.test.ts. M: apps/auth/.env.example, package.json, auth.ts, server.ts. |
| 60ba5040569098ab0901974434b0dfbd9c4e8561 — 2026-11-28 11:35:31 +05:30 | Adds ERP user invitation/reset services, session revocation on deactivation, encrypted PAN support, CSP/cross-site checks and secret-safe link logging; migration 0038 widens PAN storage and supplies a separate encryption CLI. | A: apps/api/migrations/versions/0038_vendor_pan_encrypted.py, admin/auth_service.py, tests/test_access_security.py. M: apps/api/.env.example, admin/users.py, cli.py, config.py, masters/parties.py, observability.py, route snapshot, tests/test_db.py, docs/DEPLOYMENT_AND_OPERATIONS.md, FRONTEND_BACKEND_GUIDE.md, PROJECT_ROADMAP.md. |
| e76d3774fb1f2980396b2b5c7b80020853062c04 — 2026-11-28 12:03:16 +05:30 | Adds a least-privilege Auth database role/grants command and documentation; no new route or migration in this commit. | M: apps/api/src/heyyerp_api/cli.py, rbac/seed.py, docs/DEPLOYMENT_AND_OPERATIONS.md. |
| b458b5b484ba9f27e4f68f48dca033adc6109615 — 2026-11-28 12:31:01 +05:30 | Adds voucher exports to CSV/Tally XML and biometric attendance punch-log endpoints/tests. | A: apps/api/src/heyyerp_api/finance/export.py, hr/punches.py, tests/test_accounting_export.py, tests/test_attendance_punches.py. M: router.py, business_rules/registry.py, snapshots/catalog.json, snapshots/routes.json, docs/FRONTEND_BACKEND_GUIDE.md, PROJECT_ROADMAP.md. |
| 8f83b238b789b8ed4c0a881748a39dc39a8ebbae — 2026-11-28 14:34:30 +05:30 | Adds migration 0039 for compound QA ranges, batch measures, purchase returns/debit-note links and fixed asset sale value; updates spares-store, batch QA, return and asset approval logic. | A: migrations/versions/0039_must_gaps.py, inventory/returns.py, tests/test_must_gaps.py. M: router.py, business_rules/registry.py, finance/assets.py, finance/gst.py, inventory/grn.py, maintenance/breakdowns.py, manufacturing/batches.py, manufacturing/compounds.py, procurement/numbering.py, rbac/catalog.py, workflow/registry.py, test snapshots, tests/test_db.py, tests/test_fixed_assets.py, tests/test_payables.py, docs/DEPLOYMENT_AND_OPERATIONS.md, FRONTEND_BACKEND_GUIDE.md, PROJECT_ROADMAP.md. |
| af44824909a4440dca777e11dad01c25705fc9dc — 2026-11-28 14:55:31 +05:30 | Adds Code 39 PDF/ZPL labels, inventory scan, scan-based issuing/counting and tests. | A: labels/__init__.py, labels/api.py, tests/test_labels_scan.py. M: router.py, business_rules/registry.py, inventory/counts.py, inventory/issues.py, test snapshots. |
| 0c80e9bb38b18f06b4e2e22e5353b11a168721e5 — 2026-11-28 15:01:32 +05:30 | Adds material requirements planning and vendor scoring based on quality, delivery and price. | A: manufacturing/mrp.py, procurement/ratings.py, tests/test_mrp_vendor_rating.py. M: router.py, business_rules/registry.py, test snapshots. |
| f017564f658d24ab85800e60372c26c04ddb44c9 — 2026-11-28 15:09:02 +05:30 | Adds GST/e-invoice/e-way-bill workflow for inter-unit invoices and migration 0040. | A: migrations/versions/0040_interunit_gst.py, tests/test_interunit_gst.py. M: finance/gst.py, gsp/api.py, gsp/payload.py, gsp/service.py, sales/interunit.py, route snapshot, tests/test_db.py. |
| 618e38e195308cb77194e5c763fa88465cb80ef5 — 2026-11-28 15:32:13 +05:30 | Documentation-only: guide updates for labels, MRP, vendor ratings and inter-unit GST; records release step 0040. | M: docs/DEPLOYMENT_AND_OPERATIONS.md, docs/FRONTEND_BACKEND_GUIDE.md, docs/PROJECT_ROADMAP.md. |
| 92dbae9691dad6f2f8e06a47719009c7831490e2 — 2026-11-28 15:49:33 +05:30 | Adds stock-ageing/expiry, OEE cycle-time calculation, cash purchases and bulk approval; migration 0041 and tests. | A: migrations/versions/0041_should_operations.py, notify/expiry_alerts.py, procurement/cash.py, tests/test_should_ops.py. M: router.py, business_rules/registry.py, inventory/stock.py, manufacturing/equipment.py, manufacturing/shopfloor.py, notify/jobs.py, notify/queue.py, procurement/numbering.py, workflow/api.py, route/catalog snapshots, tests/test_db.py. |
| e7d1c0d0de0fdbedf1b167558919925bbe904945 — 2026-11-28 15:53:06 +05:30 | Adds mailbox watcher/sender/message APIs and migration 0042 for customer schedule e-mail previews. | A: migrations/versions/0042_mailbox.py, sales/mailbox.py, tests/test_mailbox_watcher.py. M: apps/api/.env.example, router.py, config.py, notify/jobs.py, notify/queue.py, sales/imports.py, route snapshot, tests/test_db.py. |
| a41f5fdbca6fb072b69df21a94d2f96d6b5c42f2 — 2026-11-28 15:58:34 +05:30 | Adds registered-terminal PIN sign-in, idle sign-out and optional Microsoft/Google SSO while restricting methods for MFA-required users. | A: apps/api/src/heyyerp_api/admin/terminals.py, apps/auth/src/shopfloor.ts, sso.ts, apps/api/tests/test_sign_in_method.py. M: API/Auth .env.example templates, API router/cli/config/security, API conftest and route snapshot, Auth audit/auth/internal, Auth security tests. |
| 45f8fcf1d282200e30b01b4fb245163e2a0549eb — 2026-11-28 16:03:35 +05:30 | Adds AI report-library questions and document reading for selected business documents; commit text explicitly says both are disabled until company enables them. | A: apps/api/src/heyyerp_api/ai/__init__.py, api.py, client.py, tests/test_ai_assist.py. M: apps/api/.env.example, pyproject.toml, API router, business_rules/registry.py, config.py, route/catalog snapshots. |
| 365f64f0d5c2200e65fabfba4d33a1e0dc7468ab — 2026-11-28 16:05:41 +05:30 | Extends vendor ratings with late supplies and drafted reminder capability. | M: procurement/ratings.py, route snapshot, tests/test_mrp_vendor_rating.py. |
| 720acf2084da92b39a384a649f59851d03dd0d16 — 2026-11-28 18:06:13 +05:30 | Test/documentation maintenance: closes test client event loops cleanly on Windows and documents “Should” feature releases for migrations 0041/0042. | M: apps/api/tests/conftest.py, docs/DEPLOYMENT_AND_OPERATIONS.md, FRONTEND_BACKEND_GUIDE.md, PROJECT_ROADMAP.md. |
| 3a0077880711479a142b67062e702d857ec6cdce — 2026-11-28 18:27:25 +05:30 | Adds PPAP, SPC capability/control-chart functions, attachment type ppap_element, voice-generated production-entry drafts and migration 0043. | A: migrations/versions/0043_ppap_spc.py, manufacturing/voice.py, quality/ppap.py, quality/spc.py, tests/test_ppap_spc_voice.py. M: router.py, hr/attachments.py, route snapshot, tests/test_db.py. |
| 60d7267e5ab64ab0abf8c625858aabf2f9088f1b — 2026-11-28 18:29:41 +05:30 | Adds a distinct customer portal with isolated sign-in and customer-only schedules, dispatches, invoices and PDF; migration 0044 and portal user admin. | A: migrations/versions/0044_customer_portal.py, admin/portal_users.py, portal/__init__.py, portal/api.py, tests/test_customer_portal.py. M: router.py, sales/invoice_print.py, route snapshot, tests/test_db.py, apps/auth/src/internal.ts and Auth security tests. |
| 907b1be7d808fe1e75eb3c6e336eef092c87cef3 — 2026-11-28 18:32:18 +05:30 | Adds one-time SMS sign-in for workers without e-mail on registered shop-floor terminals. | A: apps/auth/src/sms.ts. M: API admin/users.py and security.py, route snapshot and sign-in tests; Auth .env.example, guard.ts, internal.ts, shopfloor.ts and security tests. |
| 58f0762c5bdacbeaf15e2353f8ddb492c1146a16 — 2026-11-28 18:57:06 +05:30 | Documentation-only: frontend/backend guide for PPAP, SPC, voice entry, portal and SMS sign-in; release steps 0043/0044. | M: docs/DEPLOYMENT_AND_OPERATIONS.md, docs/FRONTEND_BACKEND_GUIDE.md, docs/PROJECT_ROADMAP.md. |
| 8e9a6ba5d80a6f6a27f4dfa69062c07c9216f755 — 2026-11-28 19:58:19 +05:30 | Adds PowerShell helper for local API/Auth startup against shared Railway DB and rewrites corresponding frontend/backend guide. | A: scripts/run-railway.ps1. M: docs/FRONTEND_BACKEND_GUIDE.md. The recorded diff is unusually large for documentation because the guide was substantially rewritten. |
| 4a41d67c37d51ebf677303738c00a2ba5f9ebb22 — 2026-11-28 19:58:43 +05:30 | Documentation-only correction of Railway startup commands. | M: docs/FRONTEND_BACKEND_GUIDE.md. |

### Git-range conclusions

- Commits add backend/Auth features and migrations but do not modify the updated frontend folder in this branch comparison.
- The remote branch already equals local backend clone HEAD per preserved Stage 0 evidence; this is the history range already present in back_clone, not an unpulled change set at audit time.
- Commit timestamps above are Git metadata; they are not filesystem timestamps.
- No Git state was changed by this audit.


## Stage 18 — Consolidated mismatch register, roadmap and owner questions

### Evidence-backed mismatch register

| ID | Priority / class | Finding | Frontend/API consequence | Evidence / verification boundary |
|---|---|---|---|---|
| C-01 | P1, contract/security docs | Live OpenAPI documents none of the auth security scheme or operation security requirements, and its declared responses omit common runtime 401/403/404/409 outcomes. | Generated consumers cannot discover required permissions or expected denial/conflict handling; this audit had to resolve handler dependencies from source. | Live OAS GET vs apps/api route dependencies and workflow engine. Contract verified; no forbidden requests were sent. |
| C-02 | P1, workflow UX, backend contract dependency | Approval detail shows Approve/Reject for any viewer of a pending record although eligibility is server-side and includes submitter, current assigned user/role, delegation, plant scope and override. | Eligible actor cannot be determined from current ApprovalDetail; controls may invite guaranteed 403s. Add authoritative can_decide/reason to read response, then hide/disable actions accurately. | approvals.tsx:219-230; workflow/api.py:48-73; workflow/engine.py:260-291. Source verified; runtime response not inspected. |
| C-03 | P1, generated contract | Shared live schema fields differ from FE schema in 17 shared component models; request differences include compound test ranges, cycle/cavity, tax-code mapping and stock issue lot selection. | Typed/custom forms may omit supported request fields; UI details can omit new values. Reconcile the fields that are required by approved business workflows and regenerate types from a pinned current API contract. | Stage 13; no business GET payload verified. |
| C-04 | P1, quality feature | Backend supports PPAP/SPC and attachment type ppap_element, but no PPAP/SPC page/caller exists and FE AttachmentIn enum excludes ppap_element. | Quality evidence, submission, decision and SPC chart/readings are not accessible in this ERP UI. | PPAP/SPC route batch; attachments.py:25,32-37 vs schema.d.ts:6632-6637. |
| C-05 | P1/P2, new front-end workflow | Purchase returns/debit-note, barcode scan/count, labels, MRP, vendor ratings/late supplies, cash purchases, voucher export, fixed asset sale approval, inter-unit e-invoice/EWB, mailbox, punch-log, AI and voice drafts have backend endpoints without a corresponding FE caller in the updated candidate. | These backend capabilities are not available via current ERP pages. Some may belong to separate services or hardware/integration clients; individual endpoint evidence and ownership questions are in Stages 4–10 and 15. |
| C-06 | P1/P2, admin | Backend can invite users, onboard shop-floor workers, reset passwords, manage registered terminals, manage portal users and custom roles; current UI covers user list/edit/deactivate, existing role assignment and approval rule pages, but not those new flows or role CRUD. | User and role lifecycle capability is incomplete in UI. Existing user management is not a substitute for terminal or customer-portal administration. | Stage 4 endpoint rows; admin.tsx role and user pages. |
| C-07 | P2, customer product boundary | Backend has independent customer portal identity and customer-only schedules/dispatch/invoice APIs; no portal route exists in this employee frontend. | Likely separate application boundary; do not fold into employee shell without confirmation. | Stage 7; dedicated portal source and migration 0044. |
| C-08 | P2, optional workflow | Bulk approval API has no UI caller. | Potential efficiency addition; preserve all per-item guards and failure reporting. Not required to claim current single-item approval support is absent. | Stage 4; not runtime-tested. |
| C-09 | P2, stale generated models | FE-only schema names remain in bundled generated types though their corresponding current live component names/operations are absent or renamed. | Harmless to runtime if unused, but can mislead future callers. Regenerate contract then remove only definitions proven unused. | Stage 13; no removal performed. |
| C-10 | P2, scope assurance | Direct handler evidence identifies source-level plant filtering/checks on some operations; other operations rely on shared helpers, SQL, RLS or downstream services and are not classified solely from handler text. | Current source ledger does not claim an unproven runtime gap. A dedicated endpoint-by-endpoint call-graph review and role/unit integration tests are required before asserting complete plant isolation. | Stage 12 clearly marks direct vs absent marker. No cross-plant data request was made. |
| C-11 | Verification gap | Authenticated /me, actual role grants, active plant list and representative module GET response bodies were not obtained in a permitted session. | The 12-role matrix is based on BRD, backend catalog and frontend mocks/source, not actual accounts or real data. | Stage 0/11/16. Credentials/cookies were not inspected, and no auth bypass was attempted. |
| C-12 | Verification gap | Current live database Alembic revision was not re-queried read-only in this audit. | Migration source is reviewed through 0044; live-schema compatibility and deployment revision are not currently verified. Owner’s previous 0044 statement is historical, not fresh evidence. | Stage 0/3. No migrations or database writes were performed. |
| C-13 | Test boundary | 29 frontend test files and their mocked coverage were inspected but not executed. Backend tests were not run. | All test coverage claims are source inventory only. No pass/fail result is implied. | Project audit restrictions prohibited running tests; no DB-writing checks were run. |
| C-14 | Route registry hardening | routeAccess returns allowed when no route rule matches, but App registers a finite set of module prefixes and a not-found fallback; all production route families are now inventoried. | No registered protected route was shown to bypass the parent RouteGuard in this source pass. Keep explicit allowlist/fallback review in regression suite; this is a defense-in-depth item, not a confirmed exploitable route. | routeAccess.ts:110-121; App.tsx:97-111; Status.tsx:48-70. Source only. |

### Prioritized frontend implementation roadmap

| Order | Work | Scope and acceptance |
|---:|---|---|
| 1 | Refresh and pin the frontend API contract/types to the reviewed live API version | Update bundled OpenAPI and generated types through the project's approved generation process; verify all 487 operations and 531 live schemas against the exact backend revision. Add a CI contract-diff check against a versioned artifact. Never make production browser code depend on an unpinned live schema fetch. |
| 2 | Make approval decision controls eligibility-aware | After Deepak adds an authoritative eligibility response/reason, show decision controls only when allowed; keep 409 refresh and idempotency behaviors. Add mocked cases for submitter, assigned user, role owner, delegate, override, wrong plant, and stale step. |
| 3 | Complete custom role and user lifecycle administration | Add ADMIN-only custom role CRUD using GET catalogs and existing POST/PATCH APIs; add invite, shop-floor account, reset and terminal management flows. Keep role/module/permission grant restrictions and existing PLANT_HEAD/MD read-only settings behavior. |
| 4 | Add missing core operational workflows in separately reviewable slices | Prioritize purchase returns/debit notes and scan/label workflows; then MRP and vendor performance/cash purchases; then PPAP/SPC. Each screen must use its exact live schemas, explicit plant scope, record state, permission, and error/empty states. |
| 5 | Extend finance and cross-unit workflows | Add voucher CSV/XML export, asset sale approval UI, and inter-unit invoice e-invoice/EWB controls; display approval and tax fields and handle provider pending/error states based on API response. |
| 6 | Add or separately assign integration surfaces | Confirm ownership before implementing the customer portal, biometric punch-log client, mailbox watcher configuration, AI assistant/document reader, or voice draft UI. Separate hardware/customer-facing experiences where appropriate. |
| 7 | Reconcile plant/tenant and route/action assertions with safe test accounts | Add tests for each role and restricted plant across list, search, direct details, reports, writes and cross-links. Use approved non-production accounts/fixtures; never test against shared business data without explicit approval. |
| 8 | Remove only stale frontend contract artifacts after regeneration | Search all code/tests for FE-only schema names and old contract snapshots; remove generated residue only when unused and after replacement contract tests pass. No current source deletion is proposed before that check. |

### Questions requiring Deepak / product-owner confirmation

1. Can the approval detail/read API add a backend-computed can_decide boolean and denial reason (including current step, delegation, submitter, override and plant logic), or does the product prefer visible buttons with server rejection?
2. Is the customer portal expected to be a separate frontend/service, or should this employee ERP frontend host a separate unauthenticated/auth boundary and shell?
3. Are registered terminal management, shop-floor PIN/SMS login and punch-log intended to be managed in the ERP UI, and which role may perform provisioning?
4. Do barcode scan and label endpoints target browser camera/scanner input, a native device client, or external print service? What label formats/printers are supported?
5. Which new features are launch requirements versus optional backend capabilities (cash purchase, MRP, vendor ratings, mailbox, AI, voice entry, voucher export, inter-unit GST, PPAP/SPC)?
6. What exact UI fields and acceptance states are required for purchase returns/debit note application, sale approval, vendor scoring, MRP-generated indents, PPAP evidence/decisions, and SPC out-of-signal handling?
7. The profile model treats no user_unit_scope rows as all plants and admin user schemas prohibit a restricted empty list. Confirm this is the intended invariant and that there is no need for a deny-all plant assignment.
8. Does the running development API expose an approved version/commit identifier so the 487-operation OpenAPI snapshot can be tied to an exact code commit? Current route/schema parity is observed but the process commit itself is not exposed in inspected API metadata.
9. Which authenticated role accounts are authorized for later read-only verification of /me and representative module GET shapes? No credentials or business records are needed in this audit, but a safe existing session is required.
10. Can an authorized read-only account query current alembic_version, or can the deployment pipeline provide its migration revision without exposing DB credentials?
11. Should generated OpenAPI document cookie/session security and expected 401/403/404/409 statuses, or is there a separate canonical permission catalog consumed by API clients?
12. Should regular invoice e-invoice UI patterns be reused for inter-unit invoice GSP operations, and what tax/IRN/EWB provider prerequisites apply to the development tenant?

### Current audit completion assessment

- Live OpenAPI operation inventory: **487/487 mapped** across seven endpoint batches (42 + 103 + 80 + 74 + 69 + 65 + 54).
- Backend source handler correspondence: **487/487** matched by exact HTTP method/path to a source route handler.
- Endpoint request/response contract and frontend integration mapping: recorded per operation in Stages 4–10; missing caller classifications are explicitly labeled and not inferred solely from generated OpenAPI.
- Schema comparison: shared names 451; shape drift 17; live-only names 80; frontend-only names 7.
- Production frontend route declarations: 187 literal path declarations + 1 computed route + 14 index declarations inventoried by route family.
- BRD system roles: 12 defined and compared against source role catalog and mock frontend fixtures.
- Audit limitations remain: authenticated business GETs/role accounts, current live DB revision, complete runtime 403/plant-isolation behavior, actual responsive browser rendering, and execution of tests are not verified. These are clearly identified as unverified; they are not represented as passed.


## Stage 19 — Final completion reconciliation

The original audit brief is addressed as follows:

- Source-code findings, Git/dev-branch findings, running API OpenAPI findings, and actual live response findings are explicitly separated (Stages 0–3, 17–18).
- All **487/487** live API operations are listed in seven endpoint batches and matched to backend source route handlers in the 487-row authorization/source ledger. Each operation records method/path, summary, parameters, request/response schema, frontend caller evidence and compatibility classification. Generic/untyped callers and absent caller scans are called out; OpenAPI absence is not used alone to claim a missing feature.
- The current frontend's **187 literal route declarations, one computed route declaration, and 14 index declarations** are inventoried by source family. Direct-route/module guard, nav filtering, registered landing pages, responsive source support, component-level state patterns and test inventories are described.
- All **12 BRD role codes** are compared with backend role catalog and frontend/mock support. Job titles and approval hierarchy are distinguished from system roles. No role is called runtime-verified based only on a fixture.
- Backend authorization dependencies, explicit plant-scope checks and helper/RLS caveats are recorded per operation. Tenant RLS design, user unit-scope representation and frontend plant selector behavior are documented separately.
- Schema drift, migrations, new/updated features, action-state logic, validation patterns, tests, route access, UI mismatch register, prioritized ADD/UPDATE/REMOVE roadmap, and owner questions are addressed in Stages 13–18.
- Safety was preserved: no source/backend/API/Auth configuration, database, env, Git, branch, service, or deployment changes; no writes, migrations, seeds, tests, or business operations. Only this Markdown report was updated in this continuation.

### Final unverified items (not audit sections left unfinished)

1. Authenticated /api/v1/me, role/permission payload, plant list and business GET response bodies were not available through a verified authorized browser/session. No credentials, cookies, or browser storage were accessed; no auth bypass was attempted.
2. The live API exposed health and OpenAPI but no independently verified commit identifier. Its method/path/schema surface matches the checked-out source inventory; exact process-to-Git SHA identity is not established.
3. The current live migration revision was not queried in this run. Backend migration source through 0044 was inspected; the owner’s earlier 0044 report remains historical evidence only.
4. Runtime 401/403/404/409 behavior, cross-tenant/plant isolation, and role-specific records/actions were not probed. Source guards are not presented as live HTTP verification.
5. The 29 frontend test files were inspected but not run. No tests, database writes, migrations, or browser responsive visual checks were performed.
6. Exact approved scope/ownership for separate customer portal, terminal/punch hardware, mailbox, AI and voice integrations remains a product-owner question, not a source-code fact.

These are explicitly reported verification boundaries. No requested audit category is omitted; where direct evidence was unavailable, the report states that clearly and asks the relevant owner question.