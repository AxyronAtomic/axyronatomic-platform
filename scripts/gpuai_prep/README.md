# GPU.ai preparation scripts (no billable actions)

Preparation-only tooling to minimize GPU.ai paid time. **No script here rents/provisions instances, starts training/eval/publish, or modifies protected corpus/tokenizer/manifests.**

## Files
- `init_gpuai_env.sh` — create/activate venv and install from the GPU.ai lock. It refuses online installs unless `--allow-online` is explicit, uses `--no-index --find-links` with a wheelhouse, and fails on any install/pytest error instead of ignoring it.
- `verify_gpuai_env.sh` — read-only verification (pinned protected hashes, config gates, hardware/distributed CLIs, dataset/tokenizer verify + lineage, torch/CUDA probe, train_cli guard checks). Writes evidence to `artifacts/gpuai-prep-verify-*` or `--out`.
- `protected_artifacts.sha256` — read-only SHA-256 pins for configs, tokenizer/sidecar, corpus, eval, manifest splits and source registry. Do not regenerate to hide changes.
- `requirements-gpu.lock.txt` — pinned install intent (mirrors `training/native/requirements-gpu.txt` + numpy/pytest). It is **not** a full hash lock until target-specific `--hash=sha256:...` entries are added.

## One-command flows
From repo root:
```bash
# Initialization (target GPU.ai host, before billable work)
bash scripts/gpuai_prep/init_gpuai_env.sh --venv /mnt/vol/venv-axyron --wheelhouse /mnt/vol/wheelhouse/gpu --repo /path/to/repo

# Explicit online fallback (only outside billable time)
bash scripts/gpuai_prep/init_gpuai_env.sh --venv /mnt/vol/venv-axyron --repo /path/to/repo --allow-online

# Hash-pinned requirements file (must contain --hash= entries; see note below)
bash scripts/gpuai_prep/init_gpuai_env.sh --venv /mnt/vol/venv-axyron --wheelhouse /mnt/vol/wheelhouse/gpu --hashes /path/to/requirements-gpu.hashed.txt --repo /path/to/repo

# Verification (safe on CPU/local or GPU host)
bash scripts/gpuai_prep/verify_gpuai_env.sh --out artifacts/gpuai-prep-verify
# optional strict: fails on any FAIL (WARNs like no-CUDA on CPU host expected)
bash scripts/gpuai_prep/verify_gpuai_env.sh --out artifacts/gpuai-prep-verify --strict
```

## Pre-staging (do outside billable window)
```bash
export PYTHONPATH=$PWD/training/native
mkdir -p /mnt/vol/wheelhouse/gpu
python -m pip download -r scripts/gpuai_prep/requirements-gpu.lock.txt -d /mnt/vol/wheelhouse/gpu
# Optional manual hash evidence (not installable as a requirements file):
python -m pip hash /mnt/vol/wheelhouse/gpu/*.whl > scripts/gpuai_prep/requirements-gpu.hashes.txt
# For --require-hashes, use a requirements file with name==version --hash=sha256:... lines
# (e.g. pip-tools pip-compile --generate-hashes) generated on the identical target platform.
# copy repo + data artifacts (read-only on target) to persistent volume; verify sha256 after transfer
```

## Important limitations
- Target wheel hashes are platform/Python/ABI-specific (linux_x86_64, cp312, cu128). Bare `pip hash` output is **not** an installable requirements file.
- The tokenizer sidecar records a historical manifest/train split. `tokenizer_cli verify` passes for the tokenizer artifact itself, but `verify_gpuai_env.sh` reports `tokenizer_manifest_lineage` as WARN: the current corpus manifest is newer. Do not rebuild the tokenizer without authorization.
- `requirements-optional.txt` remains intentionally generic for CI and is not used by `init_gpuai_env.sh`; the GPU lock installs the pinned runtime.

## Expected guards
- 30B `train_cli --preflight/--dry-run` must **fail closed** without explicit hardware-validated distributed strategy (`fsdp_zero3_multi_gpu_multi_node` is planning-only). This is correct.
- Real GPU.ai host must show: CUDA available, BF16 supported, NCCL version, `AXYRON_GPU_PROVIDER=gpuai`, persistent volume `/mnt/vol`, and independent authorizations/gates satisfied before any future training (not handled here).

## Protected data
Do not rebuild/modify tokenizer, corpus, manifests, snapshots, or source registries. All checks are read-only.
