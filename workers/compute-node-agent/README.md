# AXYRON Compute Node Agent

Cross-platform local bootstrap for a future opt-in contributor node. This package is separate from workers/inference-agent, which remains the deployed GPU.ai worker.

## Requirements

- Node.js 20 or newer.
- Windows or Linux for the supplied per-user install scripts. macOS can run the CLI directly from the workspace.
- Optional GPU utilities: NVIDIA nvidia-smi, AMD ROCm rocm-smi on Linux, Windows PowerShell CIM, or macOS system_profiler.

## Per-user installation

Linux: run chmod +x install.sh, then ./install.sh. The default destination is ~/.local/lib/axyron-compute-node-agent; set AXYRON_COMPUTE_INSTALL_DIR to override it. Run the installed CLI with node ~/.local/lib/axyron-compute-node-agent/src/cli.mjs status.

Windows PowerShell: run .\\install.ps1 without administrator elevation. The default destination is %LOCALAPPDATA%\\Programs\\Axyron\\ComputeNodeAgent. Run the installed CLI with node "$env:LOCALAPPDATA\\Programs\\Axyron\\ComputeNodeAgent\\src\\cli.mjs" status.

The scripts copy only the workspace manifest and source modules. They do not register services, modify PATH, schedule startup, download binaries or connect to a server. No GPU driver, runtime, model, administrator privilege or external dependency is installed.

## Development commands

From the monorepo root: npm run profile --workspace=@axyron/compute-node-agent; npm run start --workspace=@axyron/compute-node-agent -- status; npm run start --workspace=@axyron/compute-node-agent -- consent --accept; npm run start --workspace=@axyron/compute-node-agent -- enable; npm run start --workspace=@axyron/compute-node-agent -- disable; npm run start --workspace=@axyron/compute-node-agent -- consent --revoke.

The default policy is disabled. Explicit consent is required before local contribution can be enabled. Revoking consent disables the local opt-in. Configuration is stored under the user's config directory; set AXYRON_COMPUTE_CONFIG_DIR to override it.

## Security boundary and limitations

- Hardware profiling uses fixed argument lists, timeouts and bounded output; it does not invoke a shell.
- Hostnames, serial numbers, MAC addresses and device identifiers are omitted from the profile.
- The agent does not accept remote commands, download code, install drivers, load models or execute inference jobs.
- Resource limits are stored as preferences only; they are not enforced against a runtime yet.
- Policy reads reject oversized files and, where supported by the OS, avoid following symbolic links. Temporary writes use exclusive random filenames and atomic replacement.
- Windows ACLs are inherited from the profile directory and are not explicitly hardened by this release.
- Controller enrollment, device certificates, heartbeat, scheduler polling and job protocol depend on Carrera 3 and do not exist here.
- Windows adapter VRAM may be unavailable or capped by legacy WMI; it is informational only.
- GPU temperature/utilization are reported only when vendor utilities expose them. Missing telemetry is null, never fabricated.
- These scripts are unsigned and are not production installers or auto-update mechanisms.

This is a bootstrap milestone, not a production-ready distributed compute client.
