# OWNER ACTION REQUIRED — AXYRON ATOMIC

This is a live checklist of external decisions that cannot be fabricated by a development agent. Do not treat historical provider/model references as current.

## Current binding decisions

- Work remains in AxyronAtomic/axyronatomic-platform on master.
- GPU.ai is the exclusive provider for the first training.
- GPU spending has no fixed cumulative USD 25 cap; authorized spending may continue up to the funds actually available. Verify the live balance and all charges before provisioning. Training, formal evaluation and publication remain separate approvals.
- Training, evaluation and publication require separate explicit authorizations.
- Hugging Face destination is AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE and must remain private.
- The owner performs manual VPS tests. Avoid requesting another test cycle until meaningful new project work (approximately 5–10%) has accumulated, unless a critical blocker requires it.

## External verification still needed when the corresponding work is ready

1. Confirm GPU.ai account access, exact GPU/VRAM, connection method, persistent storage, tariff and total cost.
2. Review the production-model architecture and verify it can fit the selected GPU.ai hardware and the funds actually available; there is no fixed cumulative USD 25 ceiling.
3. Review source-rights and corpus evidence before training authorization.
4. Verify QvaPay merchant contract, current API/signature/webhook semantics and reconciliation before real payments.
5. Approve external hosting, database, storage, domain/DNS and production deployment only when the relevant gates are ready.

No action in this checklist authorizes an agent to spend money, provision infrastructure, train, evaluate, publish or deploy.
