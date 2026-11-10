# Phase 13 — SaaS and payments progress

**Date:** 2026-11-10  
**Repository:** `AxyronAtomic/axyronatomic-platform`  
**Branch:** `phase/13-saas-payments`  
**Integration target:** `master` only. Never modify `main`.  
**PR:** https://github.com/AxyronAtomic/axyronatomic-platform/pull/35 (DRAFT / WIP)

## Progress measurement

These are engineering estimates, not certification:

- **Implemented:** code or documented contract exists in this branch or its dependencies.
- **Test coverage written:** regression tests exist in source, whether or not they have run.
- **Verified on this branch:** a successful test/build/CI run for the current branch head.
- **Real service validation:** explicitly authorized external test transaction or deployed integration with evidence.

### Current summary

| Metric | Progress |
|---|---:|
| Implementation (weighted across 18 work packages) | **62%** |
| Test coverage written | **60%** |
| Current-branch tests/build/CI verified | **0%** |
| External QvaPay test transaction validated | **0%** |
| Production validated | **0%** |

The API test file currently defines 23 test cases, including new webhook-contract, RBAC and activity-history regression cases. They have **not** been executed on this branch. CI run `42853831652` passed on earlier head `f7cbb50`: typecheck, tests, workspace builds, isolated PostgreSQL integration and native-torch checks all passed. A later run `42854172618` on `befa97f` passed typecheck and native-torch but failed two DB tests because their expected SQLite migration count still said 5 after the new provider-UUID index migration. The test expectations were updated in `ca47933`; profile migrations and email-verification gating were added after that. Latest head still requires a fresh CI run.

## Work-package breakdown

| # | Work package | Implemented | Remaining / evidence |
|---:|---|---:|---|
| 1 | Registration and login | 90% | Core flows exist; login now requires verified email; production hardening remains |
| 2 | Email verification | 80% | Hashed one-use token, optional Resend delivery, frontend verification page, resend flow and login gate; provider delivery not tested |
| 3 | Account recovery | 70% | Reset token, optional email delivery, reset page and session revocation added; end-to-end provider test pending |
| 4 | Sessions and permissions | 75% | Session listing/logout/logout-all and reset revocation exist; expiry, suspension and rotation matrix incomplete |
| 5 | Roles and RBAC | 55% | Default-deny permission matrix and granular admin mutation guards added; persisted roles remain only user/admin |
| 6 | Profiles and accounts | 75% | Editable display name, SQLite/PostgreSQL migrations, account summary and session controls added; preferences and full account lifecycle remain |
| 7 | Activity history | 75% | User-scoped activity endpoint and account UI added; retention policy and exhaustive audit coverage pending |
| 8 | Plans and subscriptions | 65% | Customer checkout, manual renewal invoices, listing/cancellation and invoice idempotency added; period state machine and production billing still need tests |
| 9 | Credits and ledger | 60% | Reuse of Phase 7 ledger and invoice credit grant exists; commercial lifecycle invariants need dedicated tests |
| 10 | Transactional reservation/consumption | 60% | Inference reservation/settlement exists; SaaS purchase/subscription cross-flow coverage pending |
| 11 | Credit release | 65% | Inference release lifecycle exists; cross-flow recovery and refund interaction not verified |
| 12 | Renewals | 55% | Manual renewal invoices and idempotent period advancement on verified payment implemented; scheduler/grace policy and PostgreSQL race evidence pending |
| 13 | Refunds | 5% | Ledger supports refund entry type, but no safe operator workflow; provider refund contract unverified |
| 14 | Reconciliation | 10% | Provider transaction lookup capability exists; paginated checkpoint/replay/mismatch queue not implemented |
| 15 | QvaPay integration | 65% | Invoice client and documented merchant contract exist; no authenticated sandbox transaction run |
| 16 | Webhooks and idempotency | 75% | Strict merchant signature, raw-body HMAC, timestamp, remote_id correlation, atomic credit/subscription activation and duplicate handling; durable inbox and PG concurrency proof pending |
| 17 | Administration and audit | 55% | Existing admin endpoints plus permission guards; full role-specific admin UI and audit completeness pending |
| 18 | Duplicate-payment prevention | 70% | Paid-state and ledger idempotency guards exist; concurrent duplicate merchant callbacks on PostgreSQL not yet tested |

**Weighted implementation estimate: 59%.** The remaining 46% is not a single coding task; it includes major subscription, refund, reconciliation and verification work.

## Implemented in the current branch

1. `apps/api/src/lib/email.ts`: optional server-side Resend adapter. It is inert unless `EMAIL_PROVIDER=resend`, `EMAIL_API_KEY`, `EMAIL_FROM` and `APP_BASE_URL` are configured. No email was sent during this work.
2. `apps/web/src/pages/AuthActionPage.tsx` and `App.tsx`: verification and reset links now have frontend routes matching the email adapter.
3. `apps/api/src/middleware/auth.ts`: default-deny permission matrix; unknown roles are denied. Login now blocks unverified accounts and a privacy-preserving verification resend endpoint is available.
4. `apps/api/src/routes/admin.ts`: granular permission checks on recovery, plan creation, subscription assignment, credit adjustment and user-status changes.
5. `apps/api/src/routes/auth.ts`: user-scoped activity API, display-name profile update and verification resend; sensitive audit metadata is omitted.
6. `apps/web/src/pages/Account.tsx`: displays the user's activity history and supports display-name edits.
7. `apps/api/src/routes/webhooks.ts`: only accepts the documented merchant invoice signature header; rejects TopUp payload shape; validates `transaction_uuid` and local `remote_id` correlation before any credit grant.
8. `apps/api/src/app.test.ts`: regression cases added for merchant signature aliases, TopUp separation, wrong remote_id, activity privacy and default-deny RBAC.

## Critical remaining work

- Add persisted delegated role/permission management without unsafe privilege escalation.
- Complete profile/account preferences and remaining account lifecycle.
- Implement customer subscription checkout and period state machine.
- Implement manual renewal invoices with safe due-item claiming and idempotent period advancement. Automatic recurring charges remain disabled until the complete official QvaPay mandate/consent/charge/revocation contract is verified.
- Implement safe refund approvals and immutable compensating ledger entries. Do not invent a QvaPay refund endpoint.
- Implement durable webhook inbox/receipt, provider transaction pagination checkpoints, reconciliation mismatch queue and audited operator resolution.
- Add PostgreSQL integration tests for duplicate/concurrent callbacks, rollback, amount/correlation mismatch and purchase/subscription grants.
- Add tests for token delivery behavior, expiry, suspension, RBAC route coverage, renewal races, refund invariants and reconciliation replay.
- Execute CI, typecheck, tests and builds on this branch; resolve every failure before marking a gate passed.
- Validate QvaPay only in a non-production test environment with explicit authorization. No live payments or production credentials during development.

## Branch/dependency snapshot

- Phase 7 branch compares identical to `master` (0 commits ahead).
- Phase 9 branch is 7 commits ahead of `master`; it has 12 changed files. Its cloud portability changes are not integrated into `master` yet. Review/apply only the relevant safe dependencies before any merge.
- Phase 12 branch is 12 commits ahead of `master` with 7 changed files at the latest compare. Its dependency delta is not fully integrated into `master`; inspect the exact diff and integrate only required, reviewed dependencies before final Phase 13 merge.
- Phase 13 is isolated on its own branch and has an open draft PR #35 to `master`; latest comparison: 38 commits ahead, 0 behind, 16 changed files.
- Phase 14 and other phase branches remain separate; do not merge unrelated work into Phase 13.

## Safety / release decision

- No real QvaPay payment/refund, credential use, email delivery, production database mutation, deployment, VPS change or DNS change was performed.
- The owner's QvaPay approval is respected; it does not prove sandbox or production transaction success.
- Phase 13 is **IN_PROGRESS** and PR #35 remains draft. Do not merge until tests, integration gates and independent review pass.
- Never touch `main`.
