#!/usr/bin/env bash
set -euo pipefail
cd /app
# Restore gateway preflight after removing unsupported SDK client access.
# Refresh SDK client introspection after failed-run diagnostics.
# Restart gateway to inspect the previous GPU function run without launching another GPU.
# Rebuild with the GPU.ai secrets version-spec shim.
# Refresh GPU.ai function deployment payload diagnostics.
# Rebuild after SDK introspection and runtime preflight corrections.
# Reload gateway after SDK decorator compatibility fix.
# Start the private gateway with the currently pinned GPU.ai SDK compatibility layer.
# Keep the authenticated Python runtime gateway and Node worker in one private service.
/opt/axyron-gateway-venv/bin/python /app/workers/gpuai-gateway/main.py &
gateway_pid=$!
npm run start --workspace=@axyron/inference-agent &
agent_pid=$!
cleanup() {
  kill "$gateway_pid" "$agent_pid" 2>/dev/null || true
  wait "$gateway_pid" "$agent_pid" 2>/dev/null || true
}
trap cleanup EXIT TERM INT
wait -n "$gateway_pid" "$agent_pid"
