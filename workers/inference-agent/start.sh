#!/usr/bin/env bash
set -euo pipefail
cd /app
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
