# AXYRON ATOMIC GPU Inference Agent

Execution-side bridge between the control plane and the private inference runtime.

Flow: authenticate worker session -> poll authorized job -> accept -> execute against local runtime -> report completion/failure.

The control plane remains authoritative for authorization and lifecycle. The local runtime remains authoritative for model loading and generation. The agent never executes arbitrary shell commands from a job.

Required environment: GPU_BRIDGE_BASE_URL, GPU_BRIDGE_WORKER_SESSION_ID, GPU_BRIDGE_WORKER_TOKEN. Optional INFERENCE_RUNTIME_URL (default http://127.0.0.1:8090) and POLL_INTERVAL_MS (default 1500).

Runtime handshake: the agent checks `/health` and `/ready` before execution and rejects a job if the runtime's model ref, revision, or SHA-256 does not match the job authorization metadata. The runtime therefore cannot silently substitute another artifact.
