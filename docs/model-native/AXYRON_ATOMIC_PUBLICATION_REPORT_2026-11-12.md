# AXYRON ATOMIC — Publication and Test Evidence Report

**Report date:** 2026-11-12

**Repository:** `AxyronAtomic/axyronatomic-platform`

**Publication branch:** `master`

**Synchronization target:** `main` (fast-forward only)

**Implementation commit:** `61322ed4760a70bc95d4b47c132bbf12515af23c`

**Publication verification:** `master` push verified; `main` fast-forward synchronization recorded after this audit update

## Scope

This report records the local implementation and test evidence prepared for publication. It is not a GPU run, deployment record, production certification, or claim that AXYRON ATOMIC is complete.

The published change set adds:

- PostgreSQL persistence for the AEE contract layer, including transactional units of work, serializable isolation, optimistic core-state updates, concurrent-safe memory versioning and keyset pagination.
- PostgreSQL and SQLite integrity migrations for unique memory versions and paging indexes.
- API runtime selection of the PostgreSQL AEE adapter.
- Hermetic API test setup that does not depend on `data/dev.sqlite`.
- A local, non-executing Optimization Engine with bounded campaigns, cost caps, immutable trial specs and cost-aware ranking.
- Native checkpoint compatibility for `total_steps` and synchronized CUDA/PyTorch pins.
- Updated AEE implementation and completion audits.

## Test evidence

All results below were produced locally on 2026-11-12. Commands were run against the working tree described in this report.

### Python

| Suite | Command | Result |
|---|---|---|
| Full native/AEE Python suite | `PYTHONPATH=training/native python3 -m unittest discover -s tests/model-native -p 'test_*.py'` | **404 tests, 404 passed, 0 failed, 0 skipped** (112.346s) |
| AEE engines focused | `python3 -m unittest discover -s tests/model-native -p 'test_evolution_*.py'` | **98 tests, 98 passed, 0 failed** |
| Native training focused | `python3 -m unittest discover -s tests/model-native -p 'test_native_*.py'` | **62 tests, 62 passed, 0 failed** |
| Optimization and recovery focused | `python3 -m unittest tests/model-native/test_evolution_optimization.py tests/model-native/test_evolution_recovery.py` | **17 tests, 17 passed, 0 failed** |

### Node, TypeScript and persistence

| Suite | Command | Result |
|---|---|---|
| TypeScript typecheck | `npm run typecheck` | **All workspaces passed** |
| Full Node suite with PostgreSQL available | `TEST_DATABASE_URL=<isolated-temp-db> npm test` | **201 tests, 201 passed, 0 failed, 0 skipped** |
| API security/authorization focused | `node --test ... apps/api/src/app.test.ts apps/api/src/aee-contracts.test.ts` | **28 tests, 28 passed, 0 failed** |
| SQLite AEE adapter and migrations | `node --test ... packages/db/src/aee-sqlite-adapter.test.ts packages/db/src/db.test.ts` | **30 tests, 30 passed, 0 failed** |
| PostgreSQL AEE adapter | isolated PostgreSQL database | **6 tests, 6 passed, 0 failed** |
| PostgreSQL AEE API integration | isolated PostgreSQL database | **1 test, 1 passed, 0 failed** |
| Production dependency audit | `npm audit --omit=dev` | **0 vulnerabilities** |

Node workspace results from the full run with PostgreSQL:

| Workspace | Tests | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| `@axyron/api` | 41 | 41 | 0 | 0 |
| `@axyron/web` | 1 | 1 | 0 | 0 |
| `@axyron/aee` | 22 | 22 | 0 | 0 |
| `@axyron/aee-contracts` | 3 | 3 | 0 | 0 |
| `@axyron/db` | 56 | 56 | 0 | 0 |
| `@axyron/gpu-bridge` | 54 | 54 | 0 | 0 |
| `@axyron/gpu-orchestrator` | 14 | 14 | 0 | 0 |
| `@axyron/payments` | 9 | 9 | 0 | 0 |
| `@axyron/shared` | 1 | 1 | 0 | 0 |

The default Node run without `TEST_DATABASE_URL` skips 14 PostgreSQL-dependent tests. They were executed separately and in the full run above against an isolated temporary PostgreSQL database, not production data.

### Not executed

- Real GPU training or distributed training.
- Paid GPU allocation or cloud job execution.
- Model-weight publication to Hugging Face.
- Staging or production deployment.
- Production data migration or production database mutation.
- Independent third-party evidence verification.

## Functionality actually implemented

- **AEE persistence:** PostgreSQL and SQLite adapters implement the shared repository contract for core state, runs, events, policy decisions, audit entries, memory, research, evaluations, evolution, promotions and recovery records.
- **PostgreSQL integrity:** transactions, serializable isolation, optimistic core-state updates, advisory-lock plus unique-index memory versioning and keyset pagination.
- **SQLite integrity:** migration `0009_aee_persistence_integrity` adds the unique memory-version index and paging indexes.
- **PostgreSQL integrity migration:** `0010_aee_persistence_integrity.sql` adds the equivalent indexes.
- **API:** the AEE runtime selects PostgreSQL when configured and reports persistence availability instead of failing with `aee_postgres_adapter_not_implemented`.
- **Optimization:** deterministic, bounded, cost-capped campaign planning, immutable trial specs, experiment-spec materialization and cost-aware ranking. It never executes a search or training.
- **Native training hardening:** checkpoint save/load accepts and validates the historical `total_steps` horizon without weakening strict resume checks.
- **Test isolation:** API tests no longer depend on a shared local SQLite database.

## Known limitations and external validation

- No integrated autonomous cycle coordinates research, planning, execution, evaluation and learning end to end.
- No production authorization service with scoped, expiring, replay-protected grants and complete decision audit.
- No mandatory independent evidence verification before promotion or release.
- No real GPU training campaign, model release, deployment or production validation.
- Memory, research, learning, optimization, evaluation, evolution and recovery remain local, approval-gated primitives, not a production autonomous service.
- The 250B-parameter and 125K-context targets are architecture goals, not demonstrated capabilities.

## Four unresolved gaps

1. **Integrated autonomous cycle — NOT IMPLEMENTED.** The ten engines remain separate local primitives; no production scheduler/state machine coordinates them.
2. **Production authorization — NOT IMPLEMENTED.** API permissions and explicit approval booleans exist, but not a real scoped authorization service with expiry, replay protection and full audit identity.
3. **Independent evidence verification — NOT IMPLEMENTED.** Digest/HMAC primitives exist, but independent provenance validation and mandatory enforcement before promotion/release are absent.
4. **GPU training and model publication — NOT VERIFIED / NOT PERFORMED.** No real GPU run, weight publication, deployment or release evidence exists.

## Dependency and vulnerability review

- `npm audit --omit=dev` reports **0 production vulnerabilities**.
- `npm audit` reports **4 moderate, development-only findings** in `esbuild <= 0.24.2` reached through `drizzle-kit` and `@esbuild-kit/*`. GitHub Dependabot reports the corresponding moderate alert on the default branch.
- These findings are pre-existing tooling findings: this publication does not change `package-lock.json` or add dependencies. The `apps/api/package.json` and `packages/db/package.json` changes only extend test scripts.
- Remediation requires a breaking `drizzle-kit` upgrade (`npm audit fix --force`). It was not applied because it is outside the authorized publication scope and requires separate migration/tooling validation.

## Publication record

- Implementation commit pushed: `067ff90..61322ed` to `origin/master`.
- GitHub ref verification after push: `refs/heads/master` = `61322ed4760a70bc95d4b47c132bbf12515af23c`.
- `main` synchronization is fast-forward only and is performed after this audit update under the owner's explicit authorization.
- The final synchronized HEAD is the commit containing this report's publication-record update; GitHub ref equality for `master` and `main` is verified with `git ls-remote` after both pushes.
