# Deployment and operations

For whoever runs heyyERP in production (V-Rub IT or the hosting partner) and for the backend owner.
Targets that depend on V-Rub's answers (backup retention, who administers the server, domain) are marked
**[confirm S1/S2/S3]**; they are the items in `docs/VRUB_DECISIONS_AND_INPUTS.md`.

## 1. What runs

| Part | What | Port | Health |
|---|---|---|---|
| API | FastAPI (`apps/api`), image from `apps/api/Dockerfile` | 8000 | `GET /api/v1/health/live` (process is up), `GET /api/v1/health/ready` (database reachable) |
| Auth | Better Auth service (`apps/auth`) | 3001 | its own sign-in page |
| Web | React app (`apps/web`), static files | 80/443 | the page loads |
| Database | PostgreSQL 16 | 5432 | `pg_isready` |

Put the three web-facing parts behind one HTTPS reverse proxy with a valid certificate. The API trusts
the proxy headers (`--proxy-headers`). Only the proxy is reachable from outside; the database is not.

## 2. Settings (environment variables)

Secrets are marked **secret**: they live only in the host's secret store or a git-ignored `.env`, never in
git, chat or tickets.

| Variable | Meaning |
|---|---|
| `APP_ENV` | `production` in production (turns on HSTS, refuses the mock GST provider) |
| `DATABASE_URL` **secret** | API login `heyyerp_app` (not the owner), so row-level security applies |
| `MIGRATION_DATABASE_URL` **secret** | the schema owner; used only by `alembic`, never by the running API |
| `DATA_ENCRYPTION_KEY` **secret** | encrypts vendor bank account numbers; losing it makes them unreadable (section 6) |
| `ORG_TENANT_MAP`, `REQUIRED_ORG_SLUG` | which company the API serves |
| `AUTH_BASE_URL`, `WEB_BASE_URL` | public addresses; `WEB_BASE_URL` is also the only origin allowed by CORS and the base of links in messages |
| `LOG_LEVEL` | `INFO` normally |
| `AUTH_INTERNAL_TOKEN` **secret** | 32+ random characters, the **same** in the API and the auth service; lets an administrator add people and reset passwords. Keep the auth service's `/internal/*` routes unreachable from the internet at the proxy as well |
| `AUTH_LOCKOUT_FAILURES`, `AUTH_LOCKOUT_MINUTES`, `ERP_TENANT_ID` | auth service: lockout (5 and 15) and the tenant for sign-in audit rows (found by the organization slug if empty) |
| `DB_POOL_SIZE`, `DB_MAX_OVERFLOW` | connection pool, 5 and 10 by default |
| `BACKGROUND_WORKER` | `true` on **one or more** API instances: runs notifications, SLA reminders, shift alerts and GST provider retries (a database lock makes sure only one worker works at a time) |
| `MAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` **secret**, `MAIL_FROM` | e-mail (`console` only logs) |
| `WHATSAPP_PROVIDER`, `WHATSAPP_TOKEN` **secret**, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE` | WhatsApp Business (`console` only logs) |
| `GSP_PROVIDER`, `GSP_BASE_URL`, `GSP_TOKEN` **secret**, `GSP_IRN_PATH`, `GSP_IRN_CANCEL_PATH`, `GSP_EWB_PATH` | GST provider for e-invoice and e-way bill (`mock` is refused when `APP_ENV=production`) |

**The auth service must not connect as the owner or `postgres`.** After `npm run db:migrate`, run
`python -m heyyerp_api.cli auth-grants` as the owner and give the service its own login in that role
(`CREATE ROLE heyyerp_auth LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE IN ROLE
heyyerp_auth_rw;`). It can use Better Auth's tables, add ERP audit rows and look up who a sign-in is;
it cannot read ERP business data or change the schema. `npm run db:migrate` still runs with the owner.

## 3. First deployment

1. Create the database and two logins: the owner (migrations) and `heyyerp_app` (the API, created as
   described in `apps/api/README.md`: no superuser, no bypass of row-level security).
2. Set the variables above on the host.
3. `alembic upgrade head` with `MIGRATION_DATABASE_URL` (from a machine that can reach the database).
4. Start the API image; check `/api/v1/health/ready`. Start auth and web.
5. Seed the company: the tenant row, roles and permissions come from the migrations; then the
   administrator's account, the plants, users and the master data in the decisions document.
6. Run the smoke test (section 8).

## 4. Releasing a new version

1. CI is green on the commit (lint, types, tests; `.github/workflows`). Tag it: `git tag v0.x.y`.
2. **Back up the database** (section 6) and note the current Alembic revision (`alembic current`).
3. Run `alembic upgrade head` with the owner login. Migrations are written to be applied while the old
   version is still running (they add, they do not remove); a migration that cannot be is announced in the
   release notes with a short maintenance window.
4. Deploy the new API image (one instance at a time if there are several), then auth and web.
5. Smoke test (section 8). Watch the logs and the job monitor for 30 minutes.

**Revisions `0043` and `0044` (PPAP, SPC, customer portal)** go in the same release as the steps
below: `alembic upgrade head` covers them, and the one `npm run db:migrate` also adds the auth
service's `shopPhone` and `otp` tables. SMS codes stay off until the auth service has
`SMS_PROVIDER=http` with `SMS_URL` and `SMS_TOKEN` (it posts `{to, text}`; a relay is needed if the
company's SMS service expects something else).

**Revisions `0041` and `0042` with the new sign-in service need, in this order:** back up;
`alembic upgrade head`; in `apps/auth` run `npm install` and **`npm run db:migrate`** (adds the
`terminal` and `pin` tables and two session columns; **sign-in fails without it**); run
`python -m heyyerp_api.cli auth-grants` again; `pip install -e .` for the API (new package
`anthropic`); restart both services. Optional, each off until set: `MAILBOX_PROVIDER=imap` with
`IMAP_*` (API); `MICROSOFT_*` or `GOOGLE_*` (auth) and `SSO_SATISFIES_MFA` (API, only if the provider
enforces a second factor); `AI_PROVIDER=anthropic` with `ANTHROPIC_API_KEY` (API) **plus** the company
rule `aiAssistant`. Before switching AI on, the company must accept in writing where the provider
processes the data: BRD 9.4 asks for data to stay in India. `PIN_IDLE_MINUTES` (10) and
`PIN_SHIFT_HOURS` (12) are auth settings.

**Revision `0040` (GST on inter-unit invoices) needs:** back up; `alembic upgrade head`; restart the
API. No seed run. Invoices raised earlier keep no tax lines and cannot get an e-invoice (cancel and
raise again).

**Revision `0039` (debit notes, asset sale approval, t90 and specific gravity) needs:** back up;
`alembic upgrade head`; then `python -m heyyerp_api.cli seed --tenant v-rub-suspensions`, which adds the
approval rule `R-ASSET` (**without it an asset sale cannot be sent for approval**); then restart the API.
Apply the migration before running the new code: the compound, batch and asset screens read the new
columns.

**This release (28 Nov 2026) needs, in this order:** back up; `alembic upgrade head` (revision `0038`, the
vendor PAN column); in `apps/auth` run `npm install` and **`npm run db:migrate`** (adds the `loginGuard`
table; **sign-in fails without it**); set `AUTH_INTERNAL_TOKEN` in both services; restart both; then
`python -m heyyerp_api.cli encrypt-pans --tenant v-rub-suspensions` to seal PANs stored earlier. The
auth service's database login must be able to insert into `erp.audit_log` and read `erp.tenant`,
`erp.app_user` and `erp.role`, or sign-ins work but are not audited (the log says so). Existing
passwords keep working and become Argon2id at each person's next sign-in. Old code cannot read Argon2id
or sealed PANs, so do not roll back the code without restoring the backup.

## 5. Rolling back

- **Code only (no migration in this release, or the migration only added things):** redeploy the previous
  image tag. The old code runs fine on a database that has extra columns and tables. This is the normal
  rollback.
- **A migration went wrong while running:** PostgreSQL runs the whole `alembic upgrade` in one
  transaction, so a failed run leaves the database as it was. Fix forward on a new revision.
- **Data is wrong after a release:** do not run `alembic downgrade` on live data (downgrades drop what the
  migration added, including data written since). Restore from the backup taken in step 2 of section 4
  into a new database, compare, and decide with the backend owner. Because the ledger and stock records
  are append-only, wrong postings are corrected by reversals, not by editing.

## 6. Backups and restore  **[confirm S2]**

Proposed until V-Rub decides: a full `pg_dump` every night, kept for 30 days, plus the first of each month
kept for 12 months, stored in a place other than the database server (another disk, another account or
region), with the managed database's own point-in-time recovery switched on if the host offers it
(this limits loss to minutes).

```text
pg_dump --format=custom --no-owner --file heyyerp-YYYYMMDD.dump "$BACKUP_DATABASE_URL"
pg_restore --no-owner --dbname "$SCRATCH_DATABASE_URL" heyyerp-YYYYMMDD.dump
```

- **Practice a restore every month** into a scratch database and check: `alembic current` equals production,
  the trial balance of the last closed month matches the report kept at month end, and stock on hand equals
  the sum of the stock ledger. A backup that has never been restored is not a backup.
- **Encryption key:** keep `DATA_ENCRYPTION_KEY` in the company's password vault, separately from the
  database backups. A restored database without the key opens, but vendor bank account numbers cannot be
  read.
- Uploaded files (kaizen photos, breakdown evidence) are stored in the database, so they are in the dump.
- Recovery targets (how much data may be lost, how long the system may be down) are V-Rub's call; the
  proposal above gives a loss of at most one day without point-in-time recovery.

## 7. Monitoring

What to watch and what each sign means:

| Where | Look for | Action |
|---|---|---|
| `/api/v1/health/ready` from the proxy or a monitoring service, every minute | not 200 | database unreachable: check the database, then the API |
| API log: one line per request `METHOD /path -> status ms rid=...` | many 5xx; slow requests (over 2000 ms) | find the `rid`, read the traceback logged with it; the user sees the same `request_id` in the error |
| `GET /api/v1/admin/jobs` (administrator) | notifications `FAILED`; relay failures; queue growing | wrong SMTP or WhatsApp credentials, or the worker is not running (`BACKGROUND_WORKER`) |
| `GET /api/v1/admin/gsp-jobs` | jobs `FAILED` or `RETRY` for long | the provider is down or rejects the data (the reason is on the job); fix and retry |
| Database | disk above 80%, connections near the limit, long-running queries | grow the disk; raise the pool or find the query |

Set alerts by e-mail or WhatsApp to the administrator for: readiness failing for 3 minutes, 5xx rate above
2% for 10 minutes, any `FAILED` GST job, disk above 80%, a failed nightly backup.

## 8. Smoke test after every release

1. `/api/v1/health/ready` answers 200; sign in; the menu loads.
2. Open the approvals inbox, a report (`/reports`) and download one as Excel.
3. Make a test purchase indent, submit it and check the approver is notified.
4. As the administrator open `/admin/jobs`: nothing failed in the last hour.
5. Check the release did not change the permission and route lists unexpectedly (the regression guards
   in CI cover this).

## 9. Security checklist before go-live  **[confirm S3]**

- [ ] HTTPS everywhere; HTTP redirects to HTTPS; the certificate renews itself.
- [ ] `APP_ENV=production`; `GSP_PROVIDER` is `http` (or e-invoice is off); no `console` mail provider.
- [ ] The API connects as `heyyerp_app`, not as the owner or `postgres`; the database is not reachable
      from the internet; the database password is not the development one.
- [ ] The auth service uses its limited login (`heyyerp_auth_rw`), not `postgres`. The development
      database's `postgres` password was shared with a developer's machine in an auth `.env` file: change
      it, and never reuse it for production.
- [ ] All secrets rotated from the development values; none in git (`git log -p | grep -i password`
      returns nothing real).
- [ ] Two-factor sign-in on for the Administrator, MD and Accounts roles (the rule is built in).
- [ ] Password policy and any IP restrictions set as decided in S3 (built: 12+ characters, Argon2id, lockout after 5 failures).
- [ ] `approvalByLink` stays off unless V-Rub accepts approving without signing in (W2).
- [ ] The development accounts and the test data are removed from the production database.
- [ ] A backup was restored successfully in the last 30 days.
- [ ] The decisions document is answered or its defaults accepted in writing.

## 10. What has not been tried yet

Be honest with go-live: these are written but could not be exercised without the real service.

- The Docker image build (no Docker engine was running when it was written).
- Sending through the company's SMTP server and WhatsApp Business account.
- The GST provider's real API (only the mock and a generic HTTP adapter exist; the exact paths follow the
  provider's document).
- Load beyond the test suite: no load test has been run yet (it is a release-check item still to do).

## 11. Demo on Railway (test data only)

For showing the system with the shared development database. Not for V-Rub's real data (section 9.4
of the BRD asks for data to stay in India) and not a substitute for sections 6, 7 and 9.

Three services in the **same Railway project and region as the database**. Only `web` is public.
It serves the frontend and passes `/api/auth/*` and `/api/v1/*` to the other two, so the browser sees
one address and the sign-in cookie reaches the API. Separate public addresses would **not** work.

| Service name | Branch | Root directory | Public domain |
|---|---|---|---|
| `auth` | `dev` | `/apps/auth` | no |
| `api` | `dev` | `/apps/api` | no |
| `web` | `Akshita-Dev` | `/apps/web` | **yes**, target port 8080 |

Create `web` first and generate its domain: the other two need it (`PUBLIC` below, with `https://`,
no trailing slash). Secrets are typed into Railway's Variables page only.

| `auth` variable | Value |
|---|---|
| `PORT` | `3001` |
| `AUTH_BASE_URL`, `WEB_BASE_URL` | `PUBLIC` |
| `DATABASE_URL` | the limited **sign-in** login (`heyyerp_auth`), on the database's private host |
| `BETTER_AUTH_SECRET` | the one already in use (a new one breaks enrolled second factors) |
| `V_RUB_ORG_SLUG` | `v-rub-suspensions` |
| `RESEND_SMTP_*`, `AUTH_EMAIL_FROM` | only with a mail service; without it invitations and password resets fail |

Never set `AUTH_SKIP_EMAIL_VERIFICATION`: the service refuses to start in production with it.

| `api` variable | Value |
|---|---|
| `PORT` | `8000` |
| `DATABASE_URL` | the limited **API** login (`heyyerp_app`), `postgresql+asyncpg://`, private host |
| `AUTH_BASE_URL` | `http://auth.railway.internal:3001` |
| `WEB_BASE_URL` | `PUBLIC` |
| `REQUIRED_ORG_SLUG`, `ORG_TENANT_MAP`, `DATA_ENCRYPTION_KEY` | the same values as in use now |

| `web` variable | Value |
|---|---|
| `PORT` | `8080` |
| `PUBLIC_URL` | `PUBLIC` (compiled into the app: redeploy after changing it) |
| `AUTH_UPSTREAM` | `auth.railway.internal:3001` |
| `API_UPSTREAM` | `api.railway.internal:8000` |

Take the private database host and port from the database service's own variables. If `web` cannot
reach `api` on the private network (an environment that is IPv6 only), set `HOST=::` on `api`.

No migration is run by any of these services.

**Check:** `PUBLIC/api/v1/health/ready` says `database: connected`; sign in at `PUBLIC`;
`PUBLIC/api/v1/me` shows your role.

**Before sharing the address:** change the database superuser password, disable or reset the test
accounts, and give every administrator a second factor.

**Tried:** the three images were built and run together in production mode behind this proxy on a
developer's machine against the development database (sign-in, data, sign-out, and the routes that
must stay closed). **Not tried:** Railway itself, its private network, mail, and sign-in rate limits
behind its proxy.

## 12. Invitation e-mail, extra access and suspending a person

**Why an invitation e-mail may not arrive.** The API makes the person's sign-in through the auth
service, and the auth service sends the e-mail through Resend. Any one of these stops it, and the
auth library only logs a failed send, so the screen used to look successful anyway. Now the answer
says whether the e-mail really left, and the invitation screen warns when it did not.

| Check | What to set |
|---|---|
| The API says "AUTH_INTERNAL_TOKEN is not set" (HTTP 503) | `AUTH_INTERNAL_TOKEN` in **`api`**, the same 32+ characters as in **`auth`** |
| The API says "refused (404)" | the two services have **different** tokens |
| "No mail service is set up" | `RESEND_SMTP_PASSWORD` (the Resend API key) in **`auth`** |
| Resend refuses the sender | `AUTH_EMAIL_FROM` must use a domain **verified in Resend** (its SPF and DKIM records in the domain's DNS) |
| The link opens the wrong site | `WEB_BASE_URL` and `AUTH_BASE_URL` = the public address |

`auth` also prints a warning at start when the token or the mail key is missing. An invitation sent
again to someone who has not yet set a password sends a **new** link; use **Reset password** on the
person's page for the same. Nothing is sent to someone who already has a password.

**Extra access for one person (migration 0045).** A person's permissions and modules are their
role's, plus the ticks an administrator adds, minus the ticks removed (`PUT /admin/users/{id}/access`,
`GET` shows the role's own, the differences and the result). The role itself never changes. Only
the ADMIN role holds `admin` and `approval.override`, and an administrator's own access is fixed.
A role change keeps the person's differences. A worker who signs in by SMS cannot be given
permissions that need a second factor.

**Suspend and restore** (`POST /admin/users/{id}/suspend` and `/unsuspend`, or the status field).
Suspending ends the open sessions, makes the sign-in refuse the person by every route (password,
second factor, PIN, company sign-in) and makes the ERP refuse every request. Their role, plants and
extra access stay, so restoring gives back exactly what they had. If the sign-in block cannot be
lifted, restoring fails and the person stays suspended. The last active administrator cannot be
suspended.

**Who is let in by default.** A person who signs up on their own has an account only: no membership
of the company, so every ERP request is refused (403). Once added to the company they still have no
ERP profile and no access (403, "No ERP profile") until an administrator gives them a role.

**Authenticator code for everyone (setting `mfaForAll`).** Off by default: only Admin, MD, Accounts and
anyone holding a money permission (`fin.voucher`, `fin.bill`, `fin.pay`) need the code. Switched on,
every person who signs in with a password needs it, and anyone without it is asked to set it up at
their next sign-in (until then the ERP refuses them). Shop-floor PIN and SMS sign-ins cannot give a
second factor, so the switch does not apply to them. It is stored with the other company settings,
but only the system administrator sees or changes it: the settings list and the single-setting read
hide it from every other role, and changing it needs the `admin` permission that only ADMIN holds.
Every change is in the audit log.
