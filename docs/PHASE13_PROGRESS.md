> **REGISTRO HISTÓRICO:** cifras, branch y CI de esta ficha corresponden al corte del 2026-11-10. El 65% es una estimación histórica de implementación, no una validación nueva del HEAD actual. El estado actual de la plataforma se publica en [PROJECT_PROGRESS.md](./PROJECT_PROGRESS.md).

# Phase 13 — SaaS and payments progress

**Historical date:** 2026-11-10  
**Repository:** `AxyronAtomic/axyronatomic-platform`  
**Branch:** `phase/13-saas-payments`  
**Integration target:** `master` only. Never modify `main`.  
**PR:** https://github.com/AxyronAtomic/axyronatomic-platform/pull/36 (DRAFT / WIP)

## Progress measurement

These are engineering estimates, not certification:

- **Implemented:** code or documented contract exists in this branch or its dependencies.
- **Test coverage written:** regression tests exist in source, whether or not they have run.
- **Verified on this branch:** a successful test/build/CI run for the current branch head.
- **Real service validation:** explicitly authorized external test transaction or deployed integration with evidence.

### Current summary

| Metric | Progress |
|---|---:|
| Implementation (weighted across 18 work packages) | **65%** |
| Test coverage written | **65%** |
| Current-branch tests/build/CI verified | **0% pending fresh run** |
| External QvaPay test transaction validated | **0%** |
| Production validated | **0%** |

The API test file currently defines 26 test cases, including the concurrent duplicate-callback regression test added in commit `a9f556f`. CI run `42857364449` completed successfully on code head `a9f556f`: typecheck, all tests, workspace builds, isolated PostgreSQL integration, native-torch tests and the native ingest-train-infer-evaluate smoke pipeline. Both `test` and `native-torch` jobs passed. This validates the code head `a9f556f`; the later `0d1b86b` change updates this progress document only.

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
| 14 | Reconciliation | 60% | Admin-only per-invoice and paginated POST /v2/transactions lookup, validates UUID/remote_id/amount and reuses signed webhook processor; persistent checkpoints and mismatch queue pending |
| 15 | QvaPay integration | 75% | Invoice creation, server-side detail lookup and paginated merchant reconciliation integrated; no authenticated sandbox transaction run |
| 16 | Webhooks and idempotency | 75% | Strict merchant signature, raw-body HMAC, timestamp, remote_id correlation, atomic credit/subscription activation and duplicate handling; durable inbox and PG concurrency proof pending |
| 17 | Administration and audit | 55% | Existing admin endpoints plus permission guards; full role-specific admin UI and audit completeness pending |
| 18 | Duplicate-payment prevention | 70% | Paid-state and ledger idempotency guards exist; concurrent duplicate merchant callbacks on PostgreSQL not yet tested |

**Historical weighted implementation estimate: 65%** (simple mean of the 18 work-package estimates above, as of 2026-11-10). This is not current-branch test evidence. The remaining 35% includes subscription lifecycle hardening, refunds, reconciliation durability and independent verification.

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

Latest GitHub comparison against `master` (commit counts are unique commits ahead; all listed branches are 0 commits behind at this snapshot). All rows were measured against `master` on 2026-11-10. Counts are unique commits ahead/behind, not a comparison between phase branches.

| Branch | Ahead | Behind | Changed files | Changes |
|---|---:|---:|---:|---:|
| `phase/06-corrective-hardening` | 10 | 0 | 3 | 127 |
| `phase/07-postgresql` | 1 | 0 | 1 | 48 |
| `phase/08-object-storage` | 13 | 0 | 9 | 670 |
| `phase/09-cloud-portability` | 8 | 0 | 14 | 379 |
| `phase/10-gpu-bridge` | 14 | 0 | 4 | 222 |
| `phase/11-native-model` | 40 | 0 | 21 | 377 |
| `phase/12-commercial-inference` | 21 | 0 | 10 | 239 |
| `phase/13-saas-payments` | 89 | 0 | 25 | 1,685 |
| `phase/14-security-quality` | 60 | 0 | 29 | 841 |
| `phase/15-production-launch` | 10 | 0 | 5 | 319 |

- Phase 7 branch currently has a one-file documentation delta against `master`; the Phase 7 code dependency is already represented in the current base source.
- Phase 9 now compares 8 commits ahead but **300 changed files / 21,497 line changes**, with a large number of repository files marked removed. Treat this branch as unsafe to merge until its history/tree is reconciled; do not merge it wholesale.
- Phase 12 has 17 commits / 8 files not yet integrated into `master`; it modifies inference API, GPU orchestrator and chat integration. Phase 13 does not merge it implicitly.
- Phase 14 has 50 commits / 26 files and overlaps Phase 13 in `apps/api/src/routes/auth.ts` and `apps/api/src/routes/billing.ts`; reconcile these changes before combining the branches.
- Phase 13 remains isolated in draft PR #36 to `master`; it is 89 commits ahead, 0 behind, 25 files changed (1,685 line changes). CI run `42857364449` passed on code head `a9f556f`; do not merge before remaining acceptance and independent review.
- Phase 6, 8, 10, 11 and 15 remain separate branches; do not merge unrelated work into Phase 13.
- Never modify `main`.

## Safety / release decision

- No real QvaPay payment/refund, credential use, email delivery, production database mutation, deployment, VPS change or DNS change was performed.
- The owner's QvaPay approval is respected; it does not prove sandbox or production transaction success.
- Phase 13 is **IN_PROGRESS** and PR #36 remains draft. Do not merge until tests, integration gates and independent review pass.
- Never touch `main`.
