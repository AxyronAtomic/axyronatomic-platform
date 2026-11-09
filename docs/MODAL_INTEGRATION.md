# Modal integration — AXYRON ATOMIC 2 (FASE 8/9 scaffold)

## Status
- **Modal = alternative GPU provider** alongside RunPod. RunPod adapter remains.
- **No deployment executed, no GPU jobs executed, no credits consumed** by this change.
- Modal function scaffold added at `infra/modal/axyron_atomic_inference.py`; **not a Stable Diffusion 1.5 motor**.

## Verified model/engine analysis
- AXYRON ATOMIC 2 (`Korzadi/AXYRON-ATOMIC-2`) is a **PEFT LoRA adapter** (safetensors ~161MB, r=16, targets q/k/v/o/gate/up/down) over **`Qwen/Qwen2.5-7B-Instruct`** (Qwen2 dense text-generation, Qwen2Tokenizer, `model_max_length` 131072 declared). No GGUF/AWQ/GPTQ artifacts published in that repo.
- **Compatible serving approach:** vLLM OpenAI-style text-generation with LoRA support for Qwen2 base + HF adapter. **Not benchmark-verified** in this environment. Exact vLLM flags, LoRA loading semantics, VRAM, effective context, throughput, and cost must be validated in an **authorized** deploy/test.
- **Unknowns (documented, not invented):** real VRAM for chosen context/batch/quantization, effective 131072 context feasibility, production license clearance for AXYRON model card + Qwen base.

## Security
- Uses `modal.Secret.from_name("huggingface-secret")` in Modal code.
- **No tokens added to code or GitHub.** `.env` remains gitignored; `.env.example` has placeholders only.
- Endpoint protection/cancellation/status APIs require authorized deployment design.

## Interfaces implemented
- `packages/gpu-orchestrator`: `ModalAdapter` + `RunpodAdapter` + `DryRunAdapter`, provider selection, validation (prompt/max tokens/context guardrail), operational budget, and `allowPaidExecution` gate.
- Modal app scaffold: `GET /health`, `POST /infer`, `POST /infer_stream` (501 until authorized vLLM streaming validation). Scale-to-zero (`scaledown_window`), hard prompt/token limits, `AXYRON_ALLOW_INFERENCE` gate.

## Required before real use (explicit authorization)
1. `modal deploy` / run only after approval (cost).
2. Set `huggingface-secret` contents (`HF_TOKEN`/`HUGGING_FACE_HUB_TOKEN`) in Modal (already stated by user to exist).
3. Configure `MODAL_AXYRON_ENDPOINT_BASE_URL` (and auth if protected) in authorized env.
4. Benchmark GPU size, context, latency, failure modes, and $/request; then set real estimates/quotas.
5. Validate LoRA + streaming behavior for the exact vLLM image/version.
