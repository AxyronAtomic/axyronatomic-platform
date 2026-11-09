# Modal — AXYRON ATOMIC 2 inference (scaffold)

**Not deployed. No GPU jobs executed.** Deploy/run only with explicit authorization (may incur Modal/HF/GPU costs).

## Model (verified)
- Adapter: `Korzadi/AXYRON-ATOMIC-2` (PEFT LoRA, safetensors) over base `Qwen/Qwen2.5-7B-Instruct`. See `docs/AXYRON_ATOMIC_2_AUDIT.md`.
- **Do not use Stable Diffusion 1.5 examples as the AXYRON ATOMIC 2 engine.**

## Secrets
- Uses existing Modal secret: `modal.Secret.from_name("huggingface-secret")`.
- No tokens in code or Git. The secret should provide `HF_TOKEN` / `HUGGING_FACE_HUB_TOKEN` as needed.

## App
- `axyron_atomic_inference.py`: vLLM-based text-generation scaffold with LoRA, `health` (GET), `infer` (POST), `infer_stream` (POST, 501 until validated). Scale-to-zero via `scaledown_window`; hard token/prompt limits; `AXYRON_ALLOW_INFERENCE` gate.

## Validation/deploy (authorized only)
```bash
# requires Modal auth + authorization to incur cost
modal serve infra/modal/axyron_atomic_inference.py   # dev
modal deploy infra/modal/axyron_atomic_inference.py  # persistent (authorized)
```
Validate LoRA flags against installed vLLM version and benchmark VRAM/context/cost before production.
