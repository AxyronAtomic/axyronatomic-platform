# AXYRON ATOMIC GPU Inference Agent

Execution-side bridge between the control plane and the private inference runtime.

Flow: authenticate the gpu.ai worker session -> poll an authorized job -> keep its lease alive -> call the private native runtime with a separate bearer token -> report completion/failure.

The control plane remains authoritative for authorization and lifecycle. The local runtime remains authoritative for model loading and generation. The agent never executes arbitrary shell commands from a job.

Required environment: GPU_BRIDGE_BASE_URL, GPU_BRIDGE_WORKER_SESSION_ID, GPU_BRIDGE_WORKER_TOKEN, INFERENCE_RUNTIME_URL and AXYRON_RUNTIME_BEARER_TOKEN. POLL_INTERVAL_MS defaults to 1500 and HEARTBEAT_INTERVAL_MS to 5000. Configure the runtime URL as a private HTTPS GPU.ai gateway/runtime address. HTTP is accepted only for localhost/loopback development when both processes share the same container. URLs containing credentials, query strings or fragments are rejected, and HTTP redirects are not followed.

Runtime handshake: the agent checks `/ready` before execution and rejects a job if the runtime's model ref, revision, or SHA-256 does not match the job authorization metadata. The runtime therefore cannot silently substitute another artifact. The gateway may report `model_loading` during GPU.ai cold start; the agent keeps heartbeats active and waits up to 45 minutes for the pinned native checkpoint to load.
