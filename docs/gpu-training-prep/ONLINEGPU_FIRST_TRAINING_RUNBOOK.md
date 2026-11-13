# OnlineGPU — first real training runbook

**Status:** preparation in progress; no GPU instance or persistent volume has been provisioned.
**Provider:** OnlineGPU (manual console + SSH; no provider API provisioning implemented).
**Model:** AxyronAtomic-v1.0-APEX-AEE
**Hugging Face destination:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` (publication locked)
**Training window:** no earlier than 2026-12-01, and only after a separate explicit owner authorization.

## 1. Binding decisions

- Google Colab T4 is retired from the first-training workflow. T4 notebooks and scripts are archival only.
- OnlineGPU is the selected first GPU provider. The initial billing tier is on-demand; Spot is deferred until interruption and resume have been validated.
- Persistent checkpoints and run outputs must be written only under `/mnt/vol`.
- The HF repository above is the only intended model destination. Changing the destination does not authorize uploading weights.
- No account funding, credit purchase, instance launch, storage purchase, dataset upload, training execution, deployment, or model publication is authorized by this runbook.

## 2. Canonical architecture and resource requirements (estimates unless measured)

Canonical config: `configs/training_axyron_first_real_training_v1.json` (`first_training_moe`, 12L, d_model 512, 8 heads/4 KV, d_ff 1024 SwiGLU, 4 routed + 1 shared experts, top-2, vocab 8192, ctx 512, BF16, grad checkpointing, seed 7, random init). Declared accounting: **108,040,704 total / 70,291,968 active params/token**. **No parameter or architecture changes.**

| Item | Estimate (planning) | Measured |
|---|---|---|
| VRAM | >=16 GB candidate class for attempt (RTX A4000 16 GB provisional); actual fit unknown for BF16 + activations/optimizer/checkpoints at ctx 512, batch 1, accum 4 | **No** (preflight/memory estimate/peak required) |
| System RAM | >=32 GB recommended (>=64 GB preferred margin) for environment, verification and overhead | **No** |
| CPU | >=8 vCPU recommended for prep/verification overhead; tokenizer built on VPS CPU | **No** |
| Storage | Persistent `/mnt/vol` sized for approved corpus + tokenizer + checkpoints/logs/metadata with margin; exact size corpus-dependent | **No** |
| Dependencies | Linux, NVIDIA driver/CUDA/PyTorch compatible stack, Python deps for `training/native`, hash/git tools; pinned versions recorded | **No** |
| BF16 | Native CUDA BF16 support required (preflight fail-closed) | **No** |
| Memory strategy | BF16, grad checkpointing, batch 1, grad accum 4, streaming, periodic eval/checkpoint; no silent offload/reduction | Configured only |
| Persistence/recovery | Durable artifacts on `/mnt/vol`, hash-verified transfer, strict resume from newest verified checkpoint | **No** |
| Security/transfer | SSH keys, no secrets in repo/logs, encrypted transfer channels where applicable, least privilege, artifact hash verification | **No** |
| Cost | Provider-published estimate only (e.g. A4000 on-demand ~USD 0.05/GPU-h, 2026-11-13 review) + storage/fees; actual cost requires approved quote/duration/cap | **No spend** |

## 3. Findings that must be closed before launch

| Finding | Current evidence | Required closure |
|---|---|---|
| Production data rights | `data/domain/sources.registry.json` has `sources: []`; 9 candidates pending (C), 5 excluded (D); no approved sources | Approve exact sources with training + commercial use, cleared rights review, evidence URLs, immutable snapshots and authorization references; preserve per-record source/license/authorization match |
| Production corpus | No approved real corpus/manifest for production | Build a separate real corpus from approved sources; deduplicate, split, hash, verify provenance and prevent train/validation/test leakage |
| Tokenizer readiness | Build/verify CLI enforces train-only + manifest/source gates when registry provided; no approved train corpus available | Prepare tokenizer on VPS CPU from approved train split only (vocab 8192 target), record hash/version/config/provenance in sidecar |
| Hardware fit | RTX A4000 16 GB provisional candidate; no measured preflight exists | Check exact GPU SKU/VRAM in OnlineGPU; run native memory estimate and hardware preflight; stop if it does not fit |
| Provider integration | `providers.py` creates a declarative SSH plan only; `api_integration=manual_console_and_ssh_no_api_calls` | Provision manually only after approval; verify SSH, CUDA, driver/PyTorch compatibility and durable volume mount |
| Checkpoint durability | Trainer writes generation-based checkpoints; provider policy requires persistent storage | Verify write/read/hash/resume against `/mnt/vol` before first paid training job |
| Release destination | Main training config identifies `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` and `release_authorized=false` | Recheck every release script/metadata before any later publication; never publish without separate approval |

## 3. Preparation sequence (no paid compute)

1. **Source approval:** populate the source registry only after rights and owner authorization are actually documented. Candidate status is not approval. Do not acquire gated data until the account owner accepts its terms.
2. **Corpus construction on the existing preparation environment:** ingest only the approved JSONL records with exact source IDs, licenses, provenance and authorization references. Use compact manifests; retain train, validation and test splits separately.
3. **Corpus verification:** run `python -m atomic_native.dataset_cli verify --manifest <manifest>`, then the source-registry gate through native preflight. The gate must report zero blockers and every record must map to an approved source.
4. **Architecture lock:** use the `first_training_moe` profile defined in `configs/training_axyron_first_real_training_v1.json`: 12 layers, width 512, vocab 8192, context 512, 4 routed + 1 shared experts, top-2 routed activation, BF16, random initialization, 1000 planned optimizer steps (batch 1, gradient accumulation 4). The declared implementation computes 108,040,704 total parameters and 70,291,968 active parameters/token. This is the first substantive real-data training plan, not the final 250B model and not a convergence or model-quality guarantee. Do not substitute the dense `small_model` preset.
5. **Tokenizer lock:** build ByteBPE on the VPS CPU using only the approved train split, target vocabulary 8192, and persist its SHA-256 plus provenance. Transfer that tokenizer to `/mnt/vol`; OnlineGPU preflight now blocks if the tokenizer artifact is absent or its vocabulary does not match. Do not spend GPU time building the tokenizer.
6. **Offline launch plan:** produce a dry-run/preflight report using profile `first_training_moe`, the real manifest, OnlineGPU provider marker, and persistent output path under `/mnt/vol`. Supply the VPS-prepared tokenizer path; its hash and train-only provenance must be verified before transfer. Any BLOCKED, FAIL or unmeasured hardware requirement stops progression.
7. **Owner approval:** only after steps 1–6 are complete, request approval for the exact OnlineGPU GPU, count, region, tier, storage, estimated duration and hard spending cap. Do not infer approval from this plan.

## 4. OnlineGPU host contract

After separate approval and manual provisioning:

- Persistent volume mounted at `/mnt/vol`.
- Set `AXYRON_GPU_PROVIDER=onlinegpu`.
- Set `AXYRON_PERSISTENT_VOLUME=/mnt/vol`.
- Keep repository checkout, logs, tokenizer, corpus manifests, checkpoints and run artifacts on durable storage as appropriate; do not put secrets in Git or logs.
- Verify `nvidia-smi`, CUDA visibility, PyTorch CUDA build, GPU name/VRAM, native BF16 capability, free disk and volume read/write. The launch preflight now fails closed if CUDA BF16 support is not verified.
- Record the exact instance SKU, region, driver, CUDA, PyTorch versions and storage details in the run evidence.
- Use SSH keys and provider secret storage. Never put HF tokens or provider credentials in the repository.
- Stop/terminate compute explicitly after checkpoint integrity and transfer verification. Confirm the persistent volume's separate billing and delete it only when its contents are backed up and no longer needed.

## 5. Native training entry point

The production-oriented path is `python -m atomic_native.train_cli --profile first_training_moe`, not `atomic_native.first_training`. The latter is explicitly a synthetic-fixture validation runner and is not suitable for the production corpus. The substantive profile is wired through scaling, launch planning, resource estimation and the OnlineGPU preflight. The earlier 8.9M/5-step profile was too close to a pipeline smoke test and is superseded.

The CLI's production preflight checks the corpus manifest, source registry, CUDA, actual CUDA BF16 support, OnlineGPU marker, persistent output path, mandatory VPS-prepared tokenizer/model vocabulary match, memory estimate, storage and validation split. The source registry is currently empty, so the production gate is expected to block.

The source and corpus audit report is available without training or spend:

    PYTHONPATH=training/native python -m atomic_native.dataset_cli report \
      --registry data/domain/sources.registry.json --manifest <verified-manifest>

A real execution is additionally gated by an explicit owner reference, a confirmed window on or after 2026-12-01, an approved budget, and a bounded cost:

    PYTHONPATH=training/native python -m atomic_native.train_cli \
      --profile first_training_moe --provider onlinegpu \
      --manifest /mnt/vol/axyron-first-training/corpus/manifest.json \
      --tokenizer /mnt/vol/axyron-first-training/tokenizer/tokenizer.json \
      --out-dir /mnt/vol/axyron-first-training/runs/first-real-run \
      --device cuda \
      --authorization-reference record:<owner-approval> \
      --confirm-training-window 2026-12-01 \
      --budget-approved-usd <cap> \
      --gpu-hourly-cost <quoted-rate> \
      --max-wall-clock-seconds <seconds>

The CLI writes `run_metadata.json` with the authorization reference, config/corpus/tokenizer hashes, git commit, provider, seed, precision, steps, tokens processed, checkpoint manifest hash, timestamps and estimated maximum cost. It refuses a second concurrent run in the same output directory through `.training-run.lock`. Dry-run and preflight only report the authorization gate; they never start training.

**Do not execute a training command yet.** The architecture is now a substantive 108M-parameter MoE plan, but the production source registry is empty and the selected OnlineGPU hardware has not been measured. The 1000-step schedule remains a planning default, not a tuned schedule. No GPU SKU or memory fit is confirmed. Until 2026-12-01 the date gate also blocks real execution.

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
- First-run architecture/profile: implemented as a 108,040,704-parameter MoE profile; alignment test added but not executed in this environment.
- Tokenizer path: VPS CPU preparation is required; OnlineGPU checks the exact 8192 vocabulary before model initialization.
- OnlineGPU hardware fit: unmeasured on a physical instance.
- Real training: not started.
- Evaluation of a real trained model: not started.
- Weights published: no.
