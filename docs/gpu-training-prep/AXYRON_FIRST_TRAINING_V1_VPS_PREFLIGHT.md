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
- presence of the configured fixture authorization basis and exact metadata match on every record;
- whether PyTorch is installed;

The authorization fields in this synthetic fixture are self-declared test metadata.
A matching value is reported as `authorization_claims_match=true`, but
`authorization_verified` remains `false`: this preflight does not independently
verify copyright, licensing, consent, or production-data rights.
- whether the output path is safe to use (a non-empty output directory is refused).

A failed preflight must be reported as-is; do not bypass authorization or safety checks.
If PyTorch is missing or cannot run, the command now emits a structured
`PREFLIGHT_BLOCKED_PYTORCH_OR_DEVICE_UNAVAILABLE` report and exits with code 2.
That is a blocked preflight, not a successful validation; it still writes no files
and starts no training.

For a CPU-only PyTorch runtime, install dependencies in an isolated environment
outside the repository (do not install CUDA wheels on the VPS):

```bash
python3 -m venv /home/korzadi/.venvs/axyron-native
source /home/korzadi/.venvs/axyron-native/bin/activate
python -m pip install --upgrade pip
python -m pip install numpy
python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
```

Then rerun the preflight using that same activated environment. This installs
runtime dependencies only; it does not execute training or provision GPU compute.

## 3. Inspect the plan without training

```bash
PYTHONPATH=training/native python3 -m atomic_native.first_training --device cpu
```

Expected status: `DRY_RUN_NO_TRAINING_STARTED`. The report explicitly says not to
start training in the current window. Do not treat the dry-run's next action as
permission to execute.

## 4. Training execution remains locked

The runner fails closed when called with `--execute` unless **both** conditions are met:

1. The config contains `execution_authorization.authorized: true` and a non-empty
   `authorization_reference` documenting the separately approved window.
2. The operator supplies `--confirm-training-window` for that invocation.

The repository config currently sets `authorized: false`. Therefore an execution
attempt is rejected before importing the trainer or creating output artifacts.
The additional CUDA confirmation remains separate and is still required for GPU use.
Do not edit this authorization or pass the confirmation flag without a new,
explicitly approved training window. This gate does not authorize paid compute,
deployment, or weight publication.

## 5. Send back the evidence

Share the complete JSON output and any error text from steps 2 and 3. Do not send
`.env`, credentials, access tokens, private keys, or other secrets.

## Explicitly out of scope

Do not add `--execute`, do not request CUDA, and do not run a training job as part of
this preflight. A separate training window and explicit approval are required before
any actual training. This fixture is synthetic and is not production training data.
