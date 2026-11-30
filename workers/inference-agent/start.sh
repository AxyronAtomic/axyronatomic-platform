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
# An expired/revoked worker credential is a safe, normal stop for the Node agent.
# Keep the private gateway alive for Railway health checks until the owner updates
# the worker secret and redeploys; do not restart the whole container in a loop.
if wait -n -p finished "$gateway_pid" "$agent_pid"; then
  status=0
else
  status=$?
fi
if [[ "${finished:-}" == "$agent_pid" && "$status" -eq 0 ]]; then
  echo '{"level":"warn","event":"inference_agent_stopped_waiting_for_credential_update"}'
  wait "$gateway_pid"
else
  exit "$status"
fi
