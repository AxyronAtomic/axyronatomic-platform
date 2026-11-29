# AXYRON ATOMIC GPU.ai Gateway

Private bearer-authenticated HTTP adapter between the AXYRON inference agent and GPU.ai Functions. It runs as a local sidecar process inside the existing inference-agent Railway service; no additional Railway service is required.

## Execution model

1. The inference agent claims an authorized job from the AXYRON API.
2. The agent calls GET /ready. The gateway starts axyron_native_inference.spawn("warmup", {}) asynchronously and immediately reports model_loading while GPU.ai performs its cold start and loads the model.
3. The gateway reports ready only after the remote function verifies the exact model revision, checkpoint SHA-256, and step.
4. The agent calls POST /generate; the gateway invokes the same GPU.ai Function while its 60-second warm window is active.
5. After generation, the gateway invalidates its readiness cache so the next job must re-check the remote machine instead of trusting stale state after scale-to-zero.

No GPU call is started by /health, Railway build, or service startup. GPU execution begins only when the authorized worker reaches /ready for a claimed job.

## Fixed model identity

- Hugging Face repo: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE
- Revision: 30c4f931aebfecce1f567d19be4ef1aa69c2044c
- Checkpoint: checkpoints/1.5b-1500/generations/checkpoint-last.pt.43c30b0505114850970d22e311ff71dc.pt
- Checkpoint SHA-256: 5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578
- Checkpoint step: 1250 (not the directory suffix 1500)
- Runtime: native atomic_native.http_runtime.InferenceRuntime; no Transformers substitution.

## GPU.ai safeguards

- GPU scheduler target: A100 80 GB (`gpu="a100_80gb"`, `min_vram_gb=80`). Runtime also checks that the selected device exposes at least 24 GiB.
- Host available memory preflight: 24 GiB. This is the current code threshold, not a guarantee that checkpoint loading will fit under every memory pressure condition.
- Local free disk preflight: 24 GiB.
- Maximum accepted machine rate: $2.00/hour (`max_price_per_hour=2.0`).
- Maximum function body time: 30 minutes.
- Warm idle period: 60 seconds; idle machines are released after that period.
- One concurrent GPU function call.
- GPU.ai organization secret HF_TOKEN is injected only into the remote function. The gateway itself never receives the Hugging Face token.

The preflight checks are guardrails, not proof that the first load will fit. A real load and inference test is still required before calling the service production-ready.

## Railway variables

Set on this service:

- GPUAI_API_KEY: reference the existing API service variable; do not duplicate or paste the key.
- AXYRON_RUNTIME_BEARER_TOKEN: random secret of at least 32 characters, shared by reference with the API and inference agent.

The API and agent also need INFERENCE_RUNTIME_URL=https://inference.axyronatomic.com after the custom domain is attached. The API needs the immutable AXYRON_MODEL_REVISION and explicit paid-execution authorization. The API's worker session ID must reference the existing inference-agent session variable.

## HTTP contract

- GET /health: public liveness only.
- GET /ready: bearer-authenticated; returns ready=false,error=model_loading during cold start and immutable model identity only after successful verification.
- POST /load: authenticated warm-up/status endpoint.
- POST /generate: authenticated native generation; accepts request_id, prompt, max_tokens and temperature. Its response includes the GPU.ai generation-run cost and the preceding warmup-run cost when the SDK exposes them. Missing receipts are marked unmeasured, never converted to zero.

The gateway has no public domain; keep it on the Railway private network and require the shared bearer token. Per-run cost receipts do not include every startup/idle charge; reconcile them against account-level GET /v1/usage. Never log prompts, bearer tokens, API keys, or Hugging Face credentials.
