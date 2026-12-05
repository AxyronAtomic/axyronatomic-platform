# AXYRON Compute Node Agent

Cross-platform local bootstrap for a future opt-in contributor node. This package is intentionally separate from `workers/inference-agent`, which remains the deployed GPU.ai worker.

## Requirements

- Node.js 20 or newer
- Windows, Linux or macOS
- Optional GPU utilities for richer telemetry:
  - NVIDIA: `nvidia-smi`
  - AMD ROCm on Linux: `rocm-smi`
  - Windows fallback: PowerShell CIM display-adapter metadata
  - macOS fallback: `system_profiler SPDisplaysDataType`

No GPU driver, runtime, model or administrator privilege is installed by this bootstrap.

## Commands

From this workspace:

```sh
npm run profile --workspace=@axyron/compute-node-agent
npm run start --workspace=@axyron/compute-node-agent -- status
npm run start --workspace=@axyron/compute-node-agent -- consent --accept
npm run start --workspace=@axyron/compute-node-agent -- enable
npm run start --workspace=@axyron/compute-node-agent -- policy --gpu 35 --temperature 78 --bandwidth 5
npm run start --workspace=@axyron/compute-node-agent -- disable
npm run start --workspace=@axyron/compute-node-agent -- consent --revoke
```

The default policy is disabled. Explicit consent is required before local contribution can be enabled. Revoking consent immediately disables the local opt-in. Configuration is written atomically under the user's config directory with owner-only permissions on POSIX systems. Set `AXYRON_COMPUTE_CONFIG_DIR` to use a custom directory.

## Security boundary and current limitations

- Hardware profiling runs local read-only commands with fixed argument lists, timeouts and bounded output. It does not invoke a shell.
- The profile omits hostnames, serial numbers, MAC addresses and device identifiers.
- The agent does not accept remote commands, download code, install drivers, load models or execute inference jobs.
- Resource limits are persisted as user preferences only. They are **not yet enforced against a runtime**.
- No controller enrollment, device certificate issuance, heartbeat, scheduler polling or job protocol exists in this package. Those depend on Carrera 3's Controller/Registry contracts.
- The current Windows adapter VRAM field may be unavailable or capped by the legacy WMI field; treat it as informational, not a scheduling guarantee.
- GPU temperature/utilization are reported only when the vendor utility exposes them. Missing telemetry is represented as null, never fabricated.

This is a bootstrap milestone, not a production-ready distributed compute client.
