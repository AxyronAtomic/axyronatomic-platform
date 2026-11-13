# OnlineGPU — first real training runbook

**Status:** preparation in progress; no GPU instance or persistent volume has been provisioned.
**Provider:** OnlineGPU (manual console + SSH; no provider API provisioning implemented).
**Model:** AXYRON ATOMIC — Autonomous Evolution Engine
**Hugging Face destination:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`
**Training window:** no earlier than 2026-12-01, and only after a separate explicit owner authorization.

## 1. Binding decisions

- Google Colab T4 is retired from the first-training workflow. T4 notebooks and scripts are archival only.
- OnlineGPU is the selected first GPU provider. The initial billing tier is on-demand; Spot is deferred until interruption and resume have been validated.
- Persistent checkpoints and run outputs must be written only under `/mnt/vol`.
- The HF repository above is the only intended model destination. Changing the destination does not authorize uploading weights.
- No account funding, credit purchase, instance launch, storage purchase, dataset upload, training execution, deployment, or model publication is authorized by this runbook.

## 2. Findings that must be closed before launch

| Finding | Current evidence | Required closure |
|---|---|---|
| Production data rights | `data/domain/sources.registry.json` has `sources: []`; zero approved sources | Approve exact sources with training + commercial use, cleared rights review, evidence URLs, and authorization references; preserve per-record source/license/authorization match |
| Production corpus | Existing `configs/training_axyron_first_training_v1.json` points to a synthetic fixture and explicitly marks it non-production | Build a separate real corpus from approved sources; deduplicate, split, hash, verify provenance and prevent train/validation/test leakage |
| First-run architecture mismatch | `small_model` is a ~129M dense profile; the synthetic first-training config is a tiny MoE fixture (4 routed + 1 shared experts) | Select and implement one exact first-run MoE config/profile, calculate actual parameter count and vocabulary, then make trainer, tokenizer, preflight and checkpoint metadata agree |
| Hardware fit | RTX A4000 16 GB is only a provisional candidate; no measured preflight exists | Check the exact GPU SKU and available VRAM in OnlineGPU; run native memory estimate and hardware preflight; stop if it does not fit |
| Provider integration | `providers.py` creates a declarative SSH plan only; `api_integration=manual_console_and_ssh_no_api_calls` | Provision manually only after approval; verify SSH, CUDA, driver/PyTorch compatibility and durable volume mount |
| Checkpoint durability | Trainer writes generation-based checkpoints; provider policy requires persistent storage | Verify write/read/hash/resume against `/mnt/vol` before the first paid training job |
| Release destination | Main training config identifies `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` and `release_authorized=false` | Recheck every release script/metadata before any later publication; never publish without separate approval |

## 3. Preparation sequence (no paid compute)

1. **Source approval:** populate the source registry only after rights and owner authorization are actually documented. Candidate status is not approval. Do not acquire gated data until the account owner accepts its terms.
2. **Corpus construction on the existing preparation environment:** ingest only the approved JSONL records with exact source IDs, licenses, provenance and authorization references. Use compact manifests; retain train, validation and test splits separately.
3. **Corpus verification:** run `python -m atomic_native.dataset_cli verify --manifest <manifest>`, then the source-registry gate through native preflight. The gate must report zero blockers and every record must map to an approved source.
4. **Architecture lock:** resolve the dense-versus-MoE mismatch. Do not reuse the synthetic fixture or silently substitute the dense `small_model` preset for the intended MoE first run.
5. **Tokenizer lock:** train the tokenizer only on the real train split, with a vocabulary exactly matching the selected model config. Hash and preserve the tokenizer artifact.
6. **Offline launch plan:** produce a dry-run/preflight report using the exact profile, manifest, tokenizer, provider and persistent output path. Any BLOCKED, FAIL or unmeasured hardware requirement stops progression.
7. **Owner approval:** only after steps 1–6 are complete, request approval for the exact OnlineGPU GPU, count, region, tier, storage, estimated duration and hard spending cap. Do not infer approval from this plan.

## 4. OnlineGPU host contract

After separate approval and manual provisioning:

- Persistent volume mounted at `/mnt/vol`.
- Set `AXYRON_GPU_PROVIDER=onlinegpu`.
- Set `AXYRON_PERSISTENT_VOLUME=/mnt/vol`.
- Keep repository checkout, logs, tokenizer, corpus manifests, checkpoints and run artifacts on durable storage as appropriate; do not put secrets in Git or logs.
- Verify `nvidia-smi`, CUDA visibility, PyTorch CUDA build, GPU name/VRAM, free disk and volume read/write.
- Record the exact instance SKU, region, driver, CUDA, PyTorch versions and storage details in the run evidence.
- Use SSH keys and provider secret storage. Never put HF tokens or provider credentials in the repository.
- Stop/terminate compute explicitly after checkpoint integrity and transfer verification. Confirm the persistent volume's separate billing and delete it only when its contents are backed up and no longer needed.

## 5. Native training entry point

The production-oriented path is `python -m atomic_native.train_cli`, not `atomic_native.first_training`. The latter is explicitly a synthetic-fixture validation runner and is not suitable for the production corpus.

The CLI's production preflight checks the corpus manifest, source registry, CUDA, OnlineGPU marker, persistent output path, tokenizer/model vocabulary match, memory estimate, storage and validation split. The source registry is currently empty, so the production gate is expected to block.

**Do not execute a training command yet.** The current profile set has no approved profile that is proven to match the intended first-run MoE configuration and actual OnlineGPU memory. A safe launch command will be recorded only after the architecture and hardware findings above are closed.

## 6. Evidence required to declare the first run complete

- Approved source registry and verified real-corpus manifest, with counts and SHA-256.
- Tokenizer hash, exact vocabulary and train-split-only provenance.
- Exact model config/hash, parameter count and random-initialization lineage (no pretrained base, no Qwen, no LoRA).
- OnlineGPU hardware preflight with actual GPU model, VRAM, CUDA/PyTorch versions and measured peak memory.
- Training logs with finite losses/gradients, before/after evaluation, validation metrics and generation smoke test.
- Checkpoint + sidecar manifest hashes; successful strict resume from persistent storage.
- Independent evaluation report and dataset leakage review.
- HF release checklist targeting `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`; publication remains separately locked.

## 7. Current status

- Provider selected: yes; resource provisioned: no.
- HF destination configured in the main training config: yes; release authorized: no.
- Production sources approved: 0.
- Production corpus: not built/verified.
- First-run architecture/profile: unresolved.
- OnlineGPU hardware fit: unmeasured.
- Real training: not started.
- Evaluation of a real trained model: not started.
- Weights published: no.
