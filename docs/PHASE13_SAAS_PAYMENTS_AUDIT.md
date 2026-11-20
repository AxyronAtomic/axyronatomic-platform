> **REGISTRO HISTÓRICO:** auditoría fechada 2026-11-10; branch comparisons y findings no representan el HEAD actual. Para el avance actual, consultar [PROJECT_PROGRESS.md](./PROJECT_PROGRESS.md). No activar pagos reales sin contrato oficial y autorización.

# Phase 13 — SaaS / payments audit

**Review date:** 2026-11-10  
**Working branch:** `phase/13-saas-payments`  
**Base:** `master` at `d28e3bb188f585d468709d51e50c12595029a250`  
**Repository:** `AxyronAtomic/axyronatomic-platform`  
**Status:** `IN_PROGRESS` — audit plus first implementation cycles; acceptance gates remain open.

## 1. Branch and dependency check

- `phase/13-saas-payments` existed and pointed to the same commit as `master` at review time; no unrelated branch history needed to be discarded.
- Phase 7 PR #11 was merged into `main`, not as proof of a merge into `master`. The current `phase/07-postgresql` comparison against `master` contains only a `DATABASE.md` documentation delta; the Phase 7 source dependency used by this branch is present in the current `master` source. Do not touch `main`.
- Phase 12 PR #14 was also merged into `main`, not `master`. The current `phase/12-commercial-inference` branch remains 14 commits ahead of `master` with 8 changed files, including chat/inference/GPU orchestrator changes. Phase 13 does not import or merge those unintegrated changes; only the inference code already present in `master` is assumed.
- Phase 9 remains 7 commits ahead of `master` with 12 changed files. Its cloud portability changes are not integrated into `master`; Phase 13 has not merged them and does not assume a deployed cloud provider.
- All dependencies are treated by exact current source state and branch comparison, not by a PR's merged status against a different base branch.
- No production database migration, payment, external credential use, provider call, deploy or VPS operation was performed in this review.

## 2. Existing SaaS implementation — observed from source

| Area | Existing evidence | Audit result / gap |
|---|---|---|
| Registration/login | `apps/api/src/routes/auth.ts`; users, password hashes, auth tokens, sessions, login attempts | Base exists. Email verification delivery is still marked `pending_provider`; a real delivery adapter and delivery/retry evidence are not established. |
| Email verification | Hashed, expiring, one-use auth token flow | Token mechanics exist; delivery/provider integration and end-to-end verification remain open. |
| Password recovery | `password_reset` auth token kind and token-consumption helpers exist | Complete recovery lifecycle, email delivery, session revocation after reset and anti-enumeration behavior require verification. |
| Sessions | Hashed session tokens, expiry and revocation columns | Need explicit lifecycle tests: logout, revoke-all, password reset, expiry, suspended/blocked user, concurrent requests and token rotation. |
| RBAC | User role currently models `user` / `admin`; `requireAdmin` protects admin routes | Insufficient for the requested role/permission matrix. Define roles, permission catalogue, resource/action checks, default-deny and privilege-escalation tests. |
| Profiles/accounts | User table stores identity/status and timestamps | Dedicated profile/account lifecycle and user-facing account endpoints were not established by the reviewed route inventory. |
| Activity history | Audit log exists and several auth/admin/payment actions write rows | No complete user-scoped activity API, retention/redaction policy or exhaustive audit coverage established. |
| Plans/subscriptions | Plan listing, admin plan creation and manual subscription assignment exist | Subscription checkout, plan changes, cancellation policy, period state machine and customer self-service remain incomplete. |
| Credit ledger | SQLite/PG ledger, reservation and inference settlement/release lifecycle exist | Reuse the Phase 7 runtime ledger; do not create a second ledger implementation. Purchase/refund/subscription lifecycle integration still needs atomicity tests. |
| Reservation/consumption/release | Phase 7 hardened ledger and Phase 12 inference lifecycle | Existing inference reservation path is not proof of SaaS purchase/renewal/refund completeness. Cross-flow race tests are required. |
| Renewals | No complete renewal scheduler/state machine identified | Missing: due-subscription claiming, invoice creation, retry/grace policy, duplicate-run protection, period advancement and grant idempotency. |
| Refunds | Ledger enum includes `refund` | No complete refund workflow/provider contract/compensating ledger path identified. Must not mutate/delete prior ledger entries. |
| Reconciliation | QvaPay client supports create invoice and a transaction lookup path | No complete scheduled reconciliation workflow, cursor/watermark, mismatch queue, operator resolution and replay evidence established. |
| QvaPay webhook | Raw-body HMAC + timestamp check; invoice row lock/conditional transition; purchase credit ledger idempotency | Strong base, but current route accepts legacy signature header aliases and loose payload aliases; bind strictly to documented merchant invoice contract, validate `remote_id`, app/invoice identity and amount/currency semantics, and persist a durable webhook receipt before acknowledging. |
| Duplicate payments | Paid-state check and ledger idempotency key | Must test concurrent duplicate callbacks in PostgreSQL and SQLite, including different payload for same UUID, unknown invoice, wrong remote_id, partial amount and transaction rollback. |
| Admin/audit | Admin summary, plan creation, subscription assignment, credit adjustment, user status, inference recovery | Expand audited admin actions, actor/target metadata, permission granularity, user activity view and safe refund/reconciliation controls. |

## 3. QvaPay official contract — verified documentation snapshot

The public QvaPay documentation was checked on 2026-11-10. The merchant invoice flow is now documented, including its signed webhook contract; the older statement that merchant invoice webhook signatures were unconfirmed is stale.

| Contract item | Officially documented behavior | Implementation consequence |
|---|---|---|
| API base | `https://api.qvapay.com` | Keep base configurable; production TLS only. |
| Merchant authentication | `app-id` and `app-secret` headers for `/v2/*` | Never expose app secret in frontend, logs, errors or Git. |
| Create invoice | `POST /v2/create_invoice`; amount, description, remote_id; optional webhook, products, expire_at | Persist local invoice first with a unique local order/idempotency key; send stable local invoice ID as `remote_id`; validate returned `transaction_uuid` and URL. |
| Merchant webhook | JSON POST with `transaction_uuid`, `remote_id`, `status`, `amount` and timestamps | Treat `transaction_uuid` as provider identity and `remote_id` as local invoice correlation; validate both against stored invoice. |
| Webhook authentication | `x-qvapay-signature: sha256=<hex>`, HMAC-SHA256 over the exact raw body using app-secret; `x-qvapay-timestamp` Unix seconds | Require the documented signature and timestamp; constant-time comparison; bounded clock skew; reject missing/invalid signature. Do not accept undocumented aliases. |
| Retry/idempotency | Merchant payments can be redelivered; documented retry on 5xx/429 and key by transaction UUID | Persist unique provider event/payment identity and process atomically; acknowledge only after durable receipt/processing decision. |
| Transaction verification | `POST /v2/transactions/:uuid` is referenced by QvaPay's payment integration docs as a server-side verification fallback | Use only as reconciliation/verification, not as a browser callback substitute. Also use the documented paginated `POST /v2/transactions` for account reconciliation if appropriate. |
| Automatic charges | QvaPay docs describe authorized/automatic payments, but this repository has not established the exact customer-consent, mandate, charge, failure and revocation contract for recurring subscriptions | Do not implement automatic renewals against an assumed endpoint. Keep renewal invoices/manual payment until the full official authorization/charge contract is verified. |
| Refunds | No refund endpoint/contract was verified in this review | Do not invent a refund endpoint or status. Keep refund workflow blocked/manual until official contract and merchant permissions are verified. |

Official references:
- Introduction/authentication: https://www.qvapay.com/docs
- Create invoice: https://www.qvapay.com/docs/merchants/create-invoice
- Merchant payment/webhook and transaction verification: https://www.qvapay.com/docs/miniapps/payments
- TopUp webhook (separate contract; do not conflate with merchant invoice): https://www.qvapay.com/docs/merchants/topup-webhook
- Paginated merchant transactions: https://www.qvapay.com/docs/merchants/transactions

**Important distinction:** the TopUp webhook payload uses `uuid`, `is_partial`, `requested_usd` and `received_crypto`; it is not interchangeable with the merchant invoice webhook payload. Phase 13 uses merchant invoices for SaaS purchases unless a separate, explicitly designed TopUp product is approved.

## 4. Required implementation work before phase acceptance

1. Finish email delivery abstraction and templates; ensure tokens are hashed, one-use, expiry-bound, rate-limited and never returned outside explicitly isolated test mode.
2. Finish account recovery, revoke relevant sessions after password change/reset, and test account status enforcement on every authenticated request.
3. Introduce explicit role/permission definitions and default-deny authorization; protect all admin routes and sensitive actions with permission checks.
4. Add user profile/account endpoints and a user-scoped, privacy-filtered activity history.
5. Implement subscription state machine and manual renewal invoices first; only enable automatic QvaPay charges after its complete official mandate/authorization contract is verified.
6. Add immutable ledger compensation for refunds; never edit/delete prior credit entries. Provider refund behavior remains blocked pending verified official contract.
7. Make purchase, invoice transition, credit grant and audit record one database transaction on PostgreSQL and SQLite. Unique constraints must prevent duplicate grants even under concurrent webhook delivery.
8. Add durable webhook receipt/inbox, strict merchant payload validation, signature/timestamp verification, remote_id correlation, duplicate payload conflict detection and replay-safe processing.
9. Implement reconciliation using provider transaction lookup/listing, paginated checkpoints, mismatch records and admin resolution; never grant credits from browser redirect.
10. Add tests for email token lifecycle, session revocation, RBAC matrix, ledger invariants, reservation races, duplicate webhooks, payload mismatch, rollback, refunds, renewals, reconciliation replay and concurrent workers.
11. Add operational runbooks for retries, stuck invoices, refunds, charge disputes, webhook delivery failures, audit retention and key rotation.

## 5. Acceptance matrix

| Gate | Required evidence | Status at audit |
|---|---|---|
| Auth + email | Provider adapter, end-to-end verification and recovery tests | BLOCKED / incomplete |
| Session lifecycle | Logout/revoke/expiry/reset/suspension tests | INCOMPLETE |
| RBAC | Permission matrix + default-deny and escalation tests | INCOMPLETE |
| Profile/activity | Account endpoints + user-scoped audit tests | INCOMPLETE |
| Subscription lifecycle | State machine, renewals, cancellation and idempotent grants | INCOMPLETE |
| Ledger | PG runtime transaction tests across purchase/refund/renewal paths | PARTIAL (Phase 7 inference lifecycle evidence only) |
| Reservation lifecycle | Cross-flow concurrent reserve/consume/release tests | PARTIAL (inference flow evidence only) |
| QvaPay invoice | Contract-conformant client tests with fixtures from official docs | PARTIAL |
| QvaPay webhook | Strict signed merchant fixture tests, duplicate/replay/concurrency/rollback | PARTIAL; needs hardening |
| Refunds | Official provider contract or explicitly manual refund policy + immutable compensation tests | BLOCKED |
| Reconciliation | Pagination, lookup, mismatch and replay tests | NOT IMPLEMENTED / not evidenced |
| Admin/audit | RBAC-protected actions and complete actor/target audit coverage | PARTIAL |
| External payment validation | Explicitly authorized non-production test-mode evidence | NOT RUN |
| Production | No production transactions/deploy authorized or performed | NOT CLAIMED |

## 6. Safety and release decision

- The owner's QvaPay approval is respected. It is not evidence that this repository's credentials, webhook delivery, test-mode transactions or production transactions have been validated.
- No real payments, live API calls, account changes, secret use, deployments or VPS changes were performed.
- No payment credential or secret belongs in this repository.
- **Phase 13 is not complete and must not merge into `master` yet.** Merge only after implementation, CI/integration/concurrency evidence and independent review satisfy the phase gates. Never touch `main`.


## 7. Implementation update — 2026-11-10

The first implementation cycle is now present on `phase/13-saas-payments`:

- Optional Resend email delivery adapter added for email verification and password reset; no email delivery was executed in this review.
- Frontend routes added for verification and password-reset links.
- Default-deny role/permission matrix added; admin mutation routes now request granular permissions. Persisted roles remain `user` and `admin`; adding delegated staff roles requires a separately migrated role model.
- User-scoped activity history API and account UI added; audit metadata is intentionally not exposed.
- Merchant webhook now requires only `x-qvapay-signature`, verifies raw-body HMAC and timestamp, rejects TopUp payloads, and checks `remote_id` equals the local invoice ID before crediting.
- Regression tests were added for signature aliases, TopUp separation, remote_id mismatch, RBAC default-deny and activity privacy.

**Current estimated implementation:** 54% across the 18 work packages.  
**Current-branch validation:** no CI runs or passing checks are available yet. The API test file contains 17 test cases, but this branch's tests/build have not been run.  
**Real payment validation:** 0%. Production validation: 0%.

See `docs/PHASE13_PROGRESS.md` for the work-package percentages and remaining tasks.

### Updated assessment of previous gaps

| Area | Updated status |
|---|---|
| Email delivery | Adapter and UI flow implemented; provider delivery/end-to-end remains unverified |
| Password recovery | Adapter/UI flow and session revocation implemented; end-to-end remains unverified |
| RBAC | Permission catalogue, default-deny and admin mutation guards implemented; only persisted user/admin roles |
| Activity | User-scoped API/UI implemented; retention and full audit coverage remain |
| Merchant webhook | Strict documented signature header and remote_id correlation implemented; durable inbox and PostgreSQL race tests remain |
| Subscription checkout/renewal | Still incomplete |
| Refund workflow | Still blocked pending safe manual compensation design and provider contract evidence |
| Reconciliation | Still incomplete |


## 8. Subscription lifecycle implementation update — 2026-11-10

- Added authenticated customer subscription checkout using active plans and local invoice persistence before contacting the provider.
- Added manual renewal invoice creation, scoped to the user's own active/past-due subscription.
- Added idempotency keys scoped to a subscription period; duplicate requests return the existing invoice rather than intentionally creating a second invoice.
- Added customer subscription listing and cancellation endpoints, with owner checks and audit records.
- Updated billing UI for plans, checkout, renewal, cancellation and invoice history.
- Merchant webhook now handles `kind=subscription` in the same transaction as invoice payment: create/activate a new subscription or advance a renewal period; add subscription credits with provider-UUID idempotency.
- Added SQLite API test cases for activation, replay, renewal, duplicate intent, ownership and cancellation.

**Still not verified:** PostgreSQL integration/concurrency for subscription checkout and webhooks, CI execution, recurring automatic charge/mandate, grace-period scheduler, refunds, durable webhook inbox and reconciliation. Subscription payment behavior is implemented locally but not externally validated.


## 9. Account and migration implementation update — 2026-11-10

- Login now requires `email_verified_at`; valid credentials on an unverified account return `email_not_verified` and do not create a session.
- Added privacy-preserving verification resend: unknown, already-verified and eligible accounts all receive the same public success response; raw tokens are exposed only under the explicit non-production dev-token gate.
- Added profile display name field, authenticated update endpoint, frontend editor and user-scoped audit event.
- Added SQLite additive migration and PostgreSQL migration `0006_user_display_name.sql`.
- Added a partial unique index on non-null QvaPay provider invoice UUIDs in both SQLite and PostgreSQL migrations. This prevents one provider transaction from being linked to multiple local invoices. Before applying the PostgreSQL migration to a populated database, operators must inspect existing rows for duplicate non-null provider UUIDs; migration failure must not be bypassed by dropping data.
- API regression cases now cover unverified login/resend and profile ownership/validation.

The successful CI run `42853831652` predates these latest account and migration changes. A fresh run is required before these additions are considered verified.


## 10. Reconciliation implementation update — 2026-11-10

- Added admin-only `POST /api/admin/invoices/:id/reconcile`.
- Uses QvaPay's documented `POST /v2/transactions/:uuid` with app credentials.
- Validates provider `transaction.uuid`, `remote_id`, documented status and exact amount against the local invoice before applying any state change.
- Re-enters the same signed merchant webhook handler internally, preserving one invoice/ledger/subscription processing path and idempotency.
- Added admin UI action for pending QvaPay invoices and a test proving default users are denied and reconciliation fails closed when app credentials are absent.
- No authenticated provider request or real payment was executed.

**Remaining:** paginated `POST /v2/transactions` account reconciliation, checkpoints/watermarks, durable mismatch queue, retry/backoff and operator resolution. Per-invoice reconciliation is implemented but unverified against a live or sandbox QvaPay account.


## 11. Paginated account reconciliation update — 2026-11-10

- Added admin-only `POST /api/admin/qvapay/reconcile-page` using the documented `POST /v2/transactions` page/take contract (maximum 100).
- It matches provider rows to local invoices by `remote_id`, validates provider UUID, status and amount, and reuses the same signed webhook processor for eligible paid/cancelled rows.
- Unknown transactions and pending states are ignored; mismatches are audited; page totals and the operator-selected page are audited.
- Admin UI can process the next page manually. Persistent page checkpoints/watermarks, automatic scheduler, retry policy and durable mismatch resolution remain outstanding.
- No authenticated QvaPay API request was made during implementation.
