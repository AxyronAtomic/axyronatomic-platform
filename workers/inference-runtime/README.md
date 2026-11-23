# AXYRON ATOMIC Inference Runtime

Private, GPU-oriented runtime for the authorized Axyron Atomic checkpoint.

## Contract

- Loads only the canonical Hugging Face repository configured by environment.
- Requires an immutable revision in production.
- Requires AXYRON_MODEL_SHA256 in production and verifies the selected local artifact before loading when the configured artifact is a single file.
- Uses Transformers trust_remote_code=True because the model declares custom Axyron runtime code.
- Binds HTTP to loopback by default; the API/GPU worker transport remains the public integration boundary.
- Exposes /health, /ready, and /generate.
- /generate is disabled until the model is loaded and ready.
- No fallback model, random weights, demo response, or simulated output is permitted.

This service is intentionally separate from the SaaS API. The platform API authorizes the job; this runtime owns model loading and token generation on the GPU worker.
