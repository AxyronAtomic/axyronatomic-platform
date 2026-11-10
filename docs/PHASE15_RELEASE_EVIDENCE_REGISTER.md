# PHASE 15 — RELEASE EVIDENCE REGISTER AND ACCEPTANCE PACK

**Branch:** `phase/15-production-launch`  
**Status:** PREPARATION / NO-GO  
**Purpose:** One control sheet for collecting verifiable evidence and deciding whether the release candidate may advance. A checked box requires a linked artifact, exact commit SHA, timestamp and reviewer; a plan or statement is not evidence.

## 1. Release candidate identity

| Field | Required value |
|---|---|
| Repository | `AxyronAtomic/axyronatomic-platform` |
| Candidate branch | `phase/15-production-launch` |
| Candidate commit SHA | TBD — freeze only after upstream integration review |
| Source branch ancestry reviewed | NO |
| CI run URL and conclusion | No run returned by connected workflow lookup; trigger includes phase/* |
| Release artifact digest / provenance | TBD |
| Staging environment identifier | TBD — owner-approved provisioning required |
| Production change window | NOT SCHEDULED |
| Release decision | NO-GO |

## 2. Evidence register

Use only these statuses: `NOT_STARTED`, `IN_PROGRESS`, `BLOCKED`, `PASS_LOCAL_ONLY`, `PASS_SERVICE_REAL`. The last status requires evidence from an authorized real non-production/production service as appropriate.

| ID | Deliverable | Evidence required to close | Current status |
|---|---|---|---|
| P15-01 | Candidate freeze | Exact SHA, clean diff, branch ancestry and dependency review | BLOCKED — upstream branches diverge |
| P15-02 | CI quality | Successful required workflows on exact SHA: typecheck, tests, builds, security scans | IN_PROGRESS — CI push trigger includes phase/*; no successful run verified for this SHA |
| P15-03 | Upstream gates | G3–G11 evidence mapped to exact SHAs and test reports | BLOCKED — gates remain NOT_STARTED in master register |
| P15-04 | Environment & secrets | Approved dev/staging/prod matrix; secret names, owners, scopes and rotation evidence (never values) | IN_PROGRESS — plan documented; provider/owners TBD |
| P15-05 | Database recovery | Authorized isolated PostgreSQL migration, backup, restore, integrity and ledger-invariant report | BLOCKED — G3 |
| P15-06 | Object storage | Authorized provider integration report for multipart/resume, checksums, receipts, access and cleanup | BLOCKED — G4 |
| P15-07 | Portability | Runtime matrix, edge/node build/import results, staging smoke evidence | BLOCKED — G5 |
| P15-08 | GPU/inference | Authorized staging control-plane, worker lifecycle, inference, cost guard and cancellation evidence | BLOCKED — G6–G9 |
| P15-09 | SaaS/payment safety | Non-production provider contract verification, signed webhook/replay/reconciliation and ledger reports | BLOCKED — G10 |
| P15-10 | Security/operations | Threat-model review, scans, rate-limit/authz tests, alert test, incident drill and restore evidence | BLOCKED — G11 |
| P15-11 | Migration/cutover rehearsal | Off-temporary-VPS migration rehearsal, data reconciliation, DNS/TLS plan, rollback/forward-recovery proof | BLOCKED — no destination selected; no rehearsal |
| P15-12 | Owner release approval | Signed approval naming exact SHA, environment, action, cost ceiling, window, rollback and approver | BLOCKED — no authorization |

## 3. Required evidence record format

For every deliverable, append a record in this format; do not paste credentials or personal data:

- **ID / status:**
- **Repository and exact commit SHA:**
- **Workflow, report or artifact URL:**
- **Execution timestamp and environment:**
- **Command/test scope and result:**
- **Failure details / known limitations:**
- **Reviewer and review timestamp:**
- **Evidence integrity:** artifact SHA-256 or immutable workflow/run identifier.

A result from a different commit, local mock, fixture, screenshot without traceable run metadata, or unrepeatable manual claim does not close a service-real gate.

## 4. Mandatory stop conditions

Stop promotion immediately if any of the following occurs:
- A required workflow is missing, failed, cancelled or belongs to another SHA.
- A required upstream gate is not `PASS_SERVICE_REAL`.
- A secret is found in Git, build output, logs or artifacts.
- Database restore, ledger invariants, tenant isolation, webhook replay protection or rollback cannot be demonstrated.
- Actual provider cost, data location, retention or access scope is unknown or exceeds the approved ceiling.
- Candidate ancestry contains unreviewed divergent phase work.
- The owner approval does not identify the exact candidate SHA and specific action.

No exception may be self-approved by CI or by this checklist.

## 5. Promotion decision record

| Decision | Required record | Current state |
|---|---|---|
| Development → staging | Upstream review + CI evidence + owner approval to provision staging | NOT AUTHORIZED |
| Staging acceptance | All applicable acceptance tests + restore + alerts + rollback rehearsal | NOT STARTED |
| Staging → production | All required gates PASS_SERVICE_REAL + signed owner approval | NOT AUTHORIZED |
| Model artifact publication | G13 evidence + explicit release approval | NOT AUTHORIZED |

## 6. Explicit non-actions

This register does not authorize deployment, DNS/TLS changes, paid resource provisioning, payment activation, production data migration, VPS retirement, training, or Hugging Face weight publication. The current VPS remains temporary; destination architecture must remain portable. Any future move away from that VPS requires a separate approved migration plan and change window.

## 7. Exit criteria for Phase 15

Phase 15 can be proposed for closure only when:
1. All upstream dependencies are reconciled and reviewed against one release candidate.
2. P15-01 through P15-11 have complete, reproducible evidence and all applicable production gates are `PASS_SERVICE_REAL`.
3. Restore, operational alerting, security acceptance and rollback/forward-recovery rehearsals pass in authorized non-production environments.
4. The owner signs P15-12 for the exact candidate SHA and named release actions.
5. The final decision and evidence index are committed without changing `main`/ `master` until a separately approved integration decision.

## 8. Latest implementation note (2026-11-10)

- The repository CI workflow push filter now includes `phase/*`, so pushes to the dedicated Phase 15 branch are eligible to trigger the existing validation workflow.
- The workflow still requires Node 22, `npm ci`, workspace typecheck/tests/builds, isolated PostgreSQL integration tests and CPU PyTorch/native-model tests.
- Workflow/status lookup for the latest Phase 15 commit returned no associated run/status record. Treat this as **unverified**, not as a pass or proof that GitHub did not schedule a run.
- The workflow does not yet establish service-real gates G3–G13; it is CI evidence only.

**Current decision: NO-GO.** Documentation readiness is not production readiness.
