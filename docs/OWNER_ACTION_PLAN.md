# OWNER ACTION PLAN — AXYRON ATOMIC

**Current source of truth:** Documento Maestro del Proyecto, README.md, ROADMAP.md and docs/PROJECT_PROGRESS.md.

This document replaces the previous 2026-11-09 action plan. Historical Colab, T4 and AXYRON ATOMIC 2 references are obsolete.

## Decisions already established

- Official repository: AxyronAtomic/axyronatomic-platform, branch master.
- Model: AXYRONATOMIC-v1.0-APEX-AEE, trained from scratch with random initialization.
- AEE: ten existing engines plus thirty planned autonomous workers.
- GPU: GPU.ai exclusively for the first training.
- GPU spending is authorized up to the funds actually available; there is no fixed cumulative USD 25 cap. Verify live balance and full charges before provisioning.
- Hugging Face: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE, private.
- Training, evaluation and publication are separate authorization gates.
- The owner runs manual VPS tests; do not request repeated tests until approximately 5–10% meaningful progress unless a critical blocker requires it.

## Actions requiring owner involvement when ready

- Verify GPU.ai account, hardware, tariff, persistent storage and connection details.
- Approve the final production architecture and any execution-specific authorization.
- Approve evaluation and publication independently.
- Verify QvaPay contractual/payment details before real billing.
- Approve hosting, production deployment, DNS and migrations separately.

Development agents should continue implementation, documentation and local/CI validation without waiting for unrelated owner actions. Do not spend, deploy, train, evaluate or publish without the relevant authorization.
