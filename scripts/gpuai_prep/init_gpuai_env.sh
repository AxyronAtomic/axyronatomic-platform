#!/usr/bin/env bash
set -euo pipefail
# AXYRON GPU.ai environment bootstrap (run on target host BEFORE billable GPU time).
# Does NOT start training, provision instances, or modify protected data/corpus/tokenizer/manifests.
# Usage: bash scripts/gpuai_prep/init_gpuai_env.sh [--venv /mnt/vol/venv-axyron] [--wheelhouse /mnt/vol/wheelhouse/gpu] [--repo /path/to/repo] [--requirements FILE] [--hashes FILE] [--allow-online]
VENVDIR="${VENV:-/mnt/vol/venv-axyron}"
WHEELHOUSE=""
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REQ_FILE=""
HASHES_FILE=""
ALLOW_ONLINE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --venv) VENVDIR="$2"; shift 2;;
    --wheelhouse) WHEELHOUSE="$2"; shift 2;;
    --repo) REPO_ROOT="$2"; shift 2;;
    --requirements) REQ_FILE="$2"; shift 2;;
    --hashes) HASHES_FILE="$2"; shift 2;;
    --allow-online) ALLOW_ONLINE=1; shift;;
    *) echo "unknown arg: $1" >&2; exit 2;;
  esac
done
REQ_FILE="${REQ_FILE:-$REPO_ROOT/scripts/gpuai_prep/requirements-gpu.lock.txt}"
if [[ ! -f "$REQ_FILE" ]]; then echo "requirements file missing: $REQ_FILE" >&2; exit 1; fi
if [[ -n "$HASHES_FILE" && ! -f "$HASHES_FILE" ]]; then echo "hashes file missing: $HASHES_FILE" >&2; exit 1; fi
if [[ -z "$WHEELHOUSE" && $ALLOW_ONLINE -ne 1 ]]; then
  echo "refusing online install: supply --wheelhouse or pass --allow-online explicitly" >&2
  exit 1
fi
if [[ -n "$WHEELHOUSE" && ! -d "$WHEELHOUSE" ]]; then echo "wheelhouse directory missing: $WHEELHOUSE" >&2; exit 1; fi
echo "== AXYRON GPU.ai init (preparation-only, no training) =="
echo "repo=$REPO_ROOT"
echo "venv=$VENVDIR"
echo "wheelhouse=${WHEELHOUSE:-<none-online-or-prestaged-not-used>}"
command -v python3 >/dev/null || { echo "python3 missing" >&2; exit 1; }
PYVER=$(python3 -c 'import sys; print("%d.%d"%sys.version_info[:2])')
echo "python=$PYVER"
if [[ ! -d "$VENVDIR" ]]; then
  python3 -m venv "$VENVDIR"
fi
VENV_PY="$VENVDIR/bin/python"
if [[ ! -x "$VENV_PY" ]]; then echo "venv python missing: $VENV_PY" >&2; exit 1; fi
if [[ -n "$WHEELHOUSE" ]]; then
  echo "Installing from wheelhouse (offline/prestaged)..."
  if [[ -n "$HASHES_FILE" ]]; then
    "$VENV_PY" -m pip install --no-index --find-links "$WHEELHOUSE" --require-hashes -r "$HASHES_FILE"
  else
    "$VENV_PY" -m pip install --no-index --find-links "$WHEELHOUSE" -r "$REQ_FILE"
    "$VENV_PY" -m pip install --no-index --find-links "$WHEELHOUSE" "pytest==7.4.4"
  fi
else
  echo "Explicit online install requested; pre-stage a wheelhouse before billable GPU time." >&2
  if [[ -n "$HASHES_FILE" ]]; then
    "$VENV_PY" -m pip install --require-hashes -r "$HASHES_FILE"
  else
    "$VENV_PY" -m pip install -r "$REQ_FILE"
    "$VENV_PY" -m pip install "pytest==7.4.4"
  fi
fi
"$VENV_PY" -m pip check
export PYTHONPATH="$REPO_ROOT/training/native${PYTHONPATH:+:$PYTHONPATH}"
echo "== versions =="
"$VENV_PY" - <<'PY'
import sys
try:
  import torch
  tv=torch.__version__; tc=getattr(torch.version,'cuda',None)
  cuda=torch.cuda.is_available(); n=torch.cuda.device_count() if cuda else 0
  bf16=torch.cuda.is_bf16_supported() if cuda else None
  nccl=torch.cuda.nccl.version() if (cuda and n>0) else None
except Exception as e:
  tv=tc=cuda=n=bf16=nccl=None; print('torch_check_error',e)
print({'python':sys.version.split()[0],'torch':tv,'torch_cuda':tc,'cuda_available':cuda,'devices':n,'bf16_supported':bf16,'nccl':nccl})
PY
echo "INIT_DONE (no training executed)"
