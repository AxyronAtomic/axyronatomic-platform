#!/usr/bin/env bash
set -euo pipefail

if [ "${ATOMIC_SKIP_HARDWARE_REPORT:-0}" != "1" ]; then
  python3 -m atomic_native.hardware || true
fi

if [ "${ATOMIC_REQUIRE_CUDA:-0}" = "1" ]; then
  python3 - <<'PY'
import sys
import torch
if not torch.cuda.is_available():
    print("atomic-entrypoint: CUDA required but not available", file=sys.stderr)
    sys.exit(1)
print(f"atomic-entrypoint: cuda available, devices={torch.cuda.device_count()}")
PY
fi

exec "$@"
