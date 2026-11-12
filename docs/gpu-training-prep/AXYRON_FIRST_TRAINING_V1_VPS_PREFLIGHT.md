# AXYRON FIRST TRAINING V1 — VPS preflight

This procedure validates the small synthetic fixture and the local Python environment.
It is **read-only**: it does not create run artifacts, start training, request a GPU,
deploy services, or publish weights.

## 1. Enter the repository

```bash
cd /path/to/axyronatomic-platform
git status --short
git branch --show-current
git rev-parse --short HEAD
```

Do not proceed if the working tree contains unrelated local changes that you have not
accounted for. The expected branch is `master`.

## 2. Run the read-only CPU preflight

```bash
PYTHONPATH=training/native python3 -m atomic_native.first_training --preflight --device cpu
```

Expected top-level status:

```text
PREFLIGHT_PASSED_NO_FILES_WRITTEN_NO_TRAINING_STARTED
```

The report checks:
- the configuration identity and safety gates;
- JSONL syntax, required metadata, unique document IDs and the configured authorization
  basis on every fixture record;
- the fixture SHA-256 and record count;
- whether PyTorch is installed;
- whether the output path is safe to use (a non-empty output directory is refused).

A failed preflight must be reported as-is; do not bypass authorization or safety checks.

## 3. Inspect the plan without training

```bash
PYTHONPATH=training/native python3 -m atomic_native.first_training --device cpu
```

Expected status: `DRY_RUN_NO_TRAINING_STARTED`.

## 4. Send back the evidence

Share the complete JSON output and any error text from steps 2 and 3. Do not send
`.env`, credentials, access tokens, private keys, or other secrets.

## Explicitly out of scope

Do not add `--execute`, do not request CUDA, and do not run a training job as part of
this preflight. A separate training window and explicit approval are required before
any actual training. This fixture is synthetic and is not production training data.
