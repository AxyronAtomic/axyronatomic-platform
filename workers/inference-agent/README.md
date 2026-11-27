# AXYRON ATOMIC GPU Inference Agent

Execution-side bridge between the control plane and the private inference runtime.

Flow: authenticate the gpu.ai worker session -> poll an authorized job -> keep its lease alive -> call the private native runtime with a separate bearer token -> report completion/failure.

The control plane remains authoritative for authorization and lifecycle. The local runtime remains authoritative for model loading and generation. The agent never executes arbitrary shell commands from a job.

Required environment: GPU_BRIDGE_BASE_URL, GPU_BRIDGE_WORKER_SESSION_ID, GPU_BRIDGE_WORKER_TOKEN, INFERENCE_RUNTIME_URL and AXYRON_RUNTIME_BEARER_TOKEN. The GPU.ai gateway runs beside this agent in the same Railway container on port 8090; set INFERENCE_RUNTIME_URL=http://127.0.0.1:8090. The API reaches that gateway over the private Railway endpoint at http://axyroninference-agent.railway.internal:8090. The API accepts HTTP only for that private Railway host and port; public runtime URLs require HTTPS. URLs containing credentials, query strings or fragments are rejected, and HTTP redirects are not followed.

Runtime handshake: the agent checks `/ready` before execution and rejects a job if the runtime's model ref, revision, or SHA-256 does not match the job authorization metadata. The runtime therefore cannot silently substitute another artifact. The gateway may report `model_loading` during GPU.ai cold start; the agent keeps heartbeats active and waits up to 45 minutes for the pinned native checkpoint to load. Railway runs the Python gateway and Node agent together using this directory's Dockerfile and `start.sh`; the gateway listens only on the existing service's private port 8090. Its `/health/auth` endpoint lets the API validate the shared bearer token and GPU.ai key presence without waking a GPU.
