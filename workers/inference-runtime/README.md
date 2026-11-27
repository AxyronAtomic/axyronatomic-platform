# AXYRON ATOMIC Native Inference Runtime

GPU-oriented runtime for the native AXYRON ATOMIC checkpoint. It intentionally does **not** load the repository-root `model.safetensors`: that file is the base/lineage artifact, not the selected training generation.

## Selected checkpoint

- Repository: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`
- File: `checkpoints/1.5b-1500/generations/checkpoint-last.pt.43c30b0505114850970d22e311ff71dc.pt`
- SHA-256: `5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578`
- Checkpoint step: **1250**. The directory name says 1500, but the selected checkpoint manifest records global_step 1250.
- Authenticity: the checkpoint manifest currently says `authenticity.verified=false`. Runtime verifies byte integrity, not authorship.

## Required runtime configuration

Set these as secrets/environment variables on the GPU worker, never in source control:

- `HF_TOKEN`: token with read access to the gated/private Hugging Face model repository.
- `AXYRON_MODEL_REVISION`: exact 40-character Hugging Face commit SHA. Branch names such as `main` are rejected.
- `AXYRON_RUNTIME_BEARER_TOKEN`: random service token of at least 32 characters; the agent must use the same value.
- `AXYRON_INFERENCE_DEVICE=cuda`
- `AXYRON_MODEL_CACHE=/models` (persistent cache recommended if the provider supports it).

The runtime downloads only the native inference package, tokenizer, selected checkpoint and its manifest at the pinned revision. It reconstructs the generation pointer layout expected by the native checkpoint verifier, then uses `atomic_native.http_runtime.InferenceRuntime`. It verifies the checkpoint digest and step after loading. It never falls back to Transformers or root `model.safetensors`.

## HTTP contract

- `GET /health`: liveness, no credentials.
- `GET /ready`: authenticated; returns the immutable model ref, revision and checkpoint SHA only after loading and verification.
- `POST /load`: authenticated explicit load trigger.
- `POST /generate`: authenticated native generation adapter. Supports 1–256 new tokens and temperature greater than zero and at most 2. The currently verified generation path is conservatively capped at a 2,048-token total context because the native generation helper currently truncates to config.context_length; the runtime rejects overlong prompts and caps output to the remaining window.
- The worker agent waits for readiness while continuing heartbeats and uses the job ID as the native request ID.

Bind to the private worker network only. Do not expose this service directly to the public internet.

## Operational limitations

- The native checkpoint is approximately 18 GB and contains training state as well as model weights. The native reader currently deserializes the verified checkpoint payload on CPU before moving model weights to the selected device; host RAM and cold-start time must be validated on the actual GPU worker.
- No GPU has been started by this change. No inference has been run against the real checkpoint.
- Scale-to-zero does not guarantee zero cost while an instance is warm, and a cold start may need to fetch the checkpoint again if the cache is not persistent.
