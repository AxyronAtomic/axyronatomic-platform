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

# Route the supported container training command through the signed-grant
# verifier. The public key must be mounted read-only by the host operator.
if [ "${1:-}" = "python3" ] && [ "${2:-}" = "-m" ] && [ "${3:-}" = "atomic_native.train_cli" ]; then
  : "${ATOMIC_TRAINING_GRANT:?signed training grant path is required}"
  : "${ATOMIC_TRAINING_PUBLIC_KEY:?owner Ed25519 public key path is required}"
  : "${ATOMIC_TRAINING_MANIFEST:?training manifest path is required}"
  : "${ATOMIC_TRAINING_PROFILE:?training profile is required}"
  : "${ATOMIC_TRAINING_AUTHORIZATION_REFERENCE:?owner authorization reference is required}"
  : "${ATOMIC_TRAINING_BUDGET_USD:?approved budget cap is required}"
  : "${ATOMIC_TRAINING_GPU_HOURLY_COST:?GPU hourly cost cap is required}"
  : "${ATOMIC_TRAINING_MAX_WALL_SECONDS:?wall-clock cap is required}"
  exec python3 -m atomic_native.training_worker \
    --grant "$ATOMIC_TRAINING_GRANT" \
    --public-key "$ATOMIC_TRAINING_PUBLIC_KEY" \
    --manifest "$ATOMIC_TRAINING_MANIFEST" \
    --profile "$ATOMIC_TRAINING_PROFILE" \
    --provider "${ATOMIC_TRAINING_PROVIDER:-gpuai}" \
    --authorization-reference "$ATOMIC_TRAINING_AUTHORIZATION_REFERENCE" \
    --budget-approved-usd "$ATOMIC_TRAINING_BUDGET_USD" \
    --gpu-hourly-cost "$ATOMIC_TRAINING_GPU_HOURLY_COST" \
    --max-wall-clock-seconds "$ATOMIC_TRAINING_MAX_WALL_SECONDS" \
    -- "$@"
fi

exec "$@"
