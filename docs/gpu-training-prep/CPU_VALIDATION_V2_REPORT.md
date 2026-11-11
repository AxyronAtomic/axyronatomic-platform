# CPU Validation V2 — report

- Repository: `AxyronAtomic/axyronatomic-platform`
- Branch: `fix/gpu-prep-hardening-v2`
- Source revision tested: `ea65269f803fdae7b5c25d7888aa3096b0dbaf35`
- CPU-only execution: as reported by Iceman on the VPS; this report was reconstructed and consolidated from the supplied execution transcript.
- Execution session timestamp shown in transcript: `2026-11-11T00:30:41.774Z` (not independently attested).

## Executive result

**CPU validation: PASS as reported; independent execution by this report author: NOT PERFORMED.**

The VPS transcript states that the branch was fast-forwarded from GitHub to the exact source revision above before tests. It reports Python 3.12.3, PyTorch 2.15.0+cpu, no CUDA runtime, and an isolated virtual environment at `/tmp/ax-venv`.

This document distinguishes reported execution evidence from independently reproduced results. No GitHub Actions run or independent CI pass is claimed.

## Environment reported

| Item | Value |
|---|---|
| Host / OS | Linux `srv1832434`, kernel `6.8.0-147-generic`, x86_64 |
| CPU | 4 vCPU, AMD EPYC 9354P |
| RAM | 15 GiB; approximately 13 GiB available |
| Python | 3.12.3 |
| PyTorch | 2.15.0+cpu |
| Environment | `/tmp/ax-venv`, isolated |
| CUDA | `torch.cuda.is_available() == False`; `torch.version.cuda == None` |
| CUDA visibility | `CUDA_VISIBLE_DEVICES=""` |
| NumPy | Not installed in the test venv |

## Reported commands and outcomes

| Suite / check | Reported final result |
|---|---:|
| `py_compile` for affected native modules and tests | PASS |
| `test_gpu_prep_hardening_v2_regressions` | 29 passed |
| `test_gpu_prep_hardening_modules` | 9 passed |
| `unittest discover -s tests/model-native -p "test_native*.py"` | 55 passed |
| `test_t4_prep` + `test_t4_progressive` | 25 passed |
| Additional phase11 / preflight / resume / CLI group | 22 passed; overlaps with native discovery |
| Secret-pattern scan excluding `.git` | No matches reported |

The transcript records initial fixture-related failures (6 in the regression suite and 1 in the native-engine test) followed by local test-only corrections and successful final reruns. No product-code correction was reported during that CPU-validation pass.

## Exact test inventory and deduplication

The repository test files were inspected by test-method name. The inventory below counts `def test_...` methods in the source files at the tested revision; this is a static inventory, not a substitute for runtime test output.

| Group / file | Test methods |
|---|---:|
| `test_gpu_prep_hardening_v2_regressions.py` | 29 |
| `test_gpu_prep_hardening_modules.py` | 9 |
| `test_native_dataset.py` | 5 |
| `test_native_engine.py` | 18 |
| `test_native_evaluation.py` | 5 |
| `test_native_growth.py` | 8 |
| `test_native_inference.py` | 3 |
| `test_native_lineage.py` | 3 |
| `test_native_manifest_flow.py` | 6 |
| `test_native_preflight.py` | 5 |
| `test_native_torch_preflight_cli.py` | 2 |
| **Native discovery subtotal** | **55** |
| `test_t4_prep.py` | 10 |
| `test_t4_progressive.py` | 15 |
| **Primary suite subtotal** | **118** |
| `test_phase11_torch.py` | 11 |
| `test_phase11_checkpoint.py` | 1 |
| `test_phase11_resume_cli.py` | 1 |
| `test_phase11_resume_train_cli.py` | 1 |
| `test_phase11_cli.py` | 1 |
| `test_native_preflight.py` (already counted in native discovery) | 5 |
| `test_native_torch_preflight_cli.py` (already counted in native discovery) | 2 |
| **Additional group reported** | **22** |

The additional group overlaps the 55-test native discovery group by 7 test methods (5 + 2) across the two preflight files. Therefore:

- Primary suite executions: 118.
- Additional group executions: 22.
- Duplicate test-method executions between groups: 7.
- **Deduplicated static inventory across all listed groups: 133 test methods.**

This count is exact for the listed source files and method names. It does not prove that every method ran successfully; runtime results remain those reported in the VPS transcript. The 22 additional executions must not be added as 22 new unique tests.

## Local fixture corrections incorporated in this publication

Two test-only fixture adjustments were described in the VPS transcript and confirmed in the subsequent local diff audit:

1. In `test_gpu_prep_hardening_v2_regressions.py`, the RNG checkpoint helper keeps the sidecar manifest's `training` and `critical_state` metadata aligned with the mutated checkpoint payload after recalculating its digest. This avoids a metadata-integrity mismatch masking the intended RNG assertions.
2. In `test_native_engine.py`, five strict-resume fixture configurations in the FP16 GradScaler round-trip test include `learning_rate: 0.0`, satisfying the strict current-config contract while preserving the test's distinct precision, scaler, and mismatch assertions.

These are test-fixture changes only; they do not alter production code or relax strict validation.

## Coverage status

| Area | Status | Scope / limitation |
|---|---|---|
| Strict checkpoint configuration and required metadata | PASS reported (CPU) | Includes missing/incomplete config and critical-field rejection |
| Optimizer, scheduler, scaler and model-state rejection | PASS reported (CPU) | Unit/regression coverage; not distributed recovery |
| Python and PyTorch CPU RNG strictness | PASS reported (CPU) | NumPy restore cannot be fully exercised with NumPy absent |
| NumPy RNG restoration | PARTIAL / NOT_VERIFIABLE | NumPy package absent; absence/error handling paths reported exercised |
| CUDA RNG device-count mismatch | PASS simulated | Mocked CUDA APIs only; not physical CUDA validation |
| Resource estimates and conservative attention assumptions | PASS reported (CPU) | Estimates are not measured GPU memory or kernel performance |
| Evidence manifests, hashes and lineage checks | PASS reported (CPU) | Does not establish availability of absent binary checkpoint artifacts |
| Static compilation and secret scan | PASS reported | Based on VPS transcript |

## Explicitly not verified

The CPU-only environment cannot establish:

- Real CUDA training or GPU kernel dispatch.
- Physical VRAM measurement or peak memory.
- Flash / efficient / xFormers attention runtime execution.
- CUDA RNG restoration on physical devices.
- NCCL or multi-GPU communication.
- Actual DDP, FSDP or ZeRO trainer integration and execution.
- Distributed checkpoint/recovery behavior.
- Actual 125K-context training, quality, throughput or memory behavior.
- Training, serving or scaling a 250B-parameter model.

These remain **NOT_VERIFIABLE / BLOCKED / PENDING**, not completed capabilities. The 250B parameters and 125K context remain future engineering targets, not achieved results.

## Git and deployment safety

The VPS transcript reports:

- Tested HEAD: `ea65269f803fdae7b5c25d7888aa3096b0dbaf35`.
- Local changes only in the two test files and this report.
- No commit, push, PR, merge, deployment, Docker restart/rebuild, infrastructure change, data deletion, credential change, or paid-GPU operation.
- `main` and `master` remained at `c67f8b46e32df27a4acc84fc6cd6e37adf6c145e`.

This publication consolidates the reported local fixture changes and report onto the existing feature branch only. It does not merge the branch into `main` or `master`.

## Final assessment

**CPU validation: PASS (reported). Documentation and test-fixture publication: recorded in this branch. Production readiness: NOT ESTABLISHED.**

A real GPU environment, measured hardware evidence, distributed trainer implementation and validation, and dedicated long-context / 250B feasibility work remain necessary before any GPU, distributed, 125K or 250B acceptance claim.
