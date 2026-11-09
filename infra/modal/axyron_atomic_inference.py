"""
AXYRON ATOMIC 2 — Modal inference service (scaffold, NOT deployed/executed).

VERIFIED MODEL FACTS (docs/AXYRON_ATOMIC_2_AUDIT.md, 2026-11-09):
- HF repo: Korzadi/AXYRON-ATOMIC-2 (public, PEFT LoRA adapter, safetensors ~161MB)
- Base model: Qwen/Qwen2.5-7B-Instruct (Qwen2, text-generation, Apache-2.0 on base card)
- adapter_config: peft_type=LORA, r=16, alpha=32, dropout=0.05, targets q/k/v/o/gate/up/down_proj
- Tokenizer model_max_length declared 131072; EFFECTIVE context is NOT benchmark-verified.

ENGINE (analysis): vLLM supports Qwen2 + LoRA for text-generation. Pin and validate exact
versions/flags before authorized deploy. Transformers+PEFT fallback is possible but slower.

SECURITY/OPS:
- Uses Modal Secret `huggingface-secret` via modal.Secret.from_name(...). Expects HF_TOKEN
  (or HUGGING_FACE_HUB_TOKEN) inside that secret. NEVER hardcode/print tokens.
- Scale-to-zero: scaledown_window set; min_containers omitted.
- Bounded prompt/tokens/timeout; inference gated by AXYRON_ALLOW_INFERENCE.
- NOT Stable Diffusion. Do NOT run/deploy without explicit authorization (cost).
"""
from __future__ import annotations

import json
import os
from typing import Any

import modal

APP_NAME = os.environ.get("AXYRON_MODAL_APP", "axyron-atomic-inference")
BASE_MODEL = os.environ.get("AXYRON_BASE_MODEL", "Qwen/Qwen2.5-7B-Instruct")
ADAPTER_REPO = os.environ.get("AXYRON_ADAPTER_REPO", "Korzadi/AXYRON-ATOMIC-2")
ADAPTER_REVISION = os.environ.get("AXYRON_ADAPTER_REVISION", "main")
MAX_MODEL_LEN = int(os.environ.get("AXYRON_MAX_MODEL_LEN", "8192"))  # conservative; 131072 declared but unverified
MAX_TOKENS_DEFAULT = int(os.environ.get("AXYRON_MAX_TOKENS_DEFAULT", "512"))
MAX_TOKENS_HARD = int(os.environ.get("AXYRON_MAX_TOKENS_HARD", "2048"))
MAX_PROMPT_CHARS = int(os.environ.get("AXYRON_MAX_PROMPT_CHARS", "24000"))
GPU = os.environ.get("AXYRON_MODAL_GPU", "A10G")
SCALEDOWN_WINDOW_S = int(os.environ.get("AXYRON_SCALEDOWN_WINDOW_S", "300"))
TIMEOUT_S = int(os.environ.get("AXYRON_TIMEOUT_S", "600"))

app = modal.App(APP_NAME)
hf_secret = modal.Secret.from_name("huggingface-secret")

# Pin ranges for reproducibility; validate compatibility before authorized deploy.
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git")
    .pip_install(
        "vllm==0.8.5",  # candidate; validate LoRA/Qwen2 behavior for target GPU before deploy
        "fastapi[standard]>=0.115.0,<1",
        "huggingface_hub>=0.26.0,<1",
        "transformers>=4.48.0,<5",
        "peft>=0.14.0,<1",
        "safetensors>=0.4.5,<1",
    )
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "VLLM_ALLOW_RUNTIME_LORA_UPDATING": "false"})
)

hf_cache = modal.Volume.from_name("axyron-hf-cache", create_if_missing=True)
vllm_cache = modal.Volume.from_name("axyron-vllm-cache", create_if_missing=True)


def _clamp_max_tokens(n: Any) -> int:
    try:
        v = int(n)
    except Exception:
        v = MAX_TOKENS_DEFAULT
    return max(1, min(v, MAX_TOKENS_HARD))


def _safe_error(e: Exception) -> dict[str, Any]:
    return {"ok": False, "error": "inference_error", "message": type(e).__name__}


@app.cls(
    image=image,
    gpu=GPU,
    secrets=[hf_secret],
    volumes={"/cache/hf": hf_cache, "/cache/vllm": vllm_cache},
    scaledown_window=SCALEDOWN_WINDOW_S,
    timeout=TIMEOUT_S,
    # min_containers omitted => scale to zero.
)
class AxyronAtomicEngine:
    @modal.enter()
    def load(self) -> None:
        os.environ["HF_HOME"] = "/cache/hf"
        os.environ["HUGGINGFACE_HUB_CACHE"] = "/cache/hf"
        os.environ["VLLM_CACHE_ROOT"] = "/cache/vllm"
        # HF_TOKEN/HUGGING_FACE_HUB_TOKEN provided by Modal secret; do not log.
        from vllm import LLM
        self.llm = LLM(
            model=BASE_MODEL,
            tokenizer=BASE_MODEL,
            trust_remote_code=False,
            download_dir="/cache/hf",
            enable_lora=True,
            max_loras=1,
            max_lora_rank=64,
            max_model_len=MAX_MODEL_LEN,
            gpu_memory_utilization=float(os.environ.get("AXYRON_GPU_MEM_UTIL", "0.90")),
            enforce_eager=os.environ.get("AXYRON_ENFORCE_EAGER", "false").lower() == "true",
        )

    @modal.method()
    def generate(self, prompt: str, max_tokens: int = MAX_TOKENS_DEFAULT, temperature: float = 0.2) -> dict[str, Any]:
        try:
            from vllm import SamplingParams
            from vllm.lora.request import LoRARequest
            prompt = (prompt or "")[:MAX_PROMPT_CHARS]
            params = SamplingParams(temperature=max(0.0, min(float(temperature), 2.0)), max_tokens=_clamp_max_tokens(max_tokens))
            lora = LoRARequest("axyron-atomic-2", 1, ADAPTER_REPO)
            outputs = self.llm.generate([prompt], sampling_params=params, lora_request=lora)
            text = outputs[0].outputs[0].text if outputs and outputs[0].outputs else ""
            usage = {
                "prompt_tokens": len(outputs[0].prompt_token_ids) if outputs else None,
                "completion_tokens": len(outputs[0].outputs[0].token_ids) if outputs and outputs[0].outputs else None,
            }
            return {"ok": True, "text": text, "usage": usage, "model": {"base": BASE_MODEL, "adapter": ADAPTER_REPO, "adapter_revision": ADAPTER_REVISION}}
        except Exception as e:
            return _safe_error(e)


@app.function(image=image, secrets=[hf_secret], scaledown_window=SCALEDOWN_WINDOW_S, timeout=30)
@modal.fastapi_endpoint(method="GET")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "axyron-atomic-inference",
        "status": "not_deployed",
        "model": {"base": BASE_MODEL, "adapter": ADAPTER_REPO, "adapter_revision": ADAPTER_REVISION, "type": "qwen2-base+peft-lora"},
        "limits": {"max_model_len_config": MAX_MODEL_LEN, "max_tokens_hard": MAX_TOKENS_HARD, "max_prompt_chars": MAX_PROMPT_CHARS},
        "streaming": "not_validated",
        "gpu_target": GPU,
        "notes": "Requires explicit authorized deploy and runtime validation. No SD1.5.",
    }


@app.function(image=image, secrets=[hf_secret], scaledown_window=SCALEDOWN_WINDOW_S, timeout=max(TIMEOUT_S, 900))
@modal.fastapi_endpoint(method="POST")
def infer(payload: dict[str, Any]) -> dict[str, Any]:
    if os.environ.get("AXYRON_ALLOW_INFERENCE", "false").lower() != "true":
        return {"ok": False, "error": "inference_disabled"}
    prompt = str(payload.get("prompt") or "")
    if not prompt:
        return {"ok": False, "error": "prompt_required"}
    if len(prompt) > MAX_PROMPT_CHARS:
        return {"ok": False, "error": "prompt_too_large"}
    try:
        return AxyronAtomicEngine().generate.remote(
            prompt=prompt,
            max_tokens=payload.get("max_tokens", MAX_TOKENS_DEFAULT),
            temperature=payload.get("temperature", 0.2),
        )
    except Exception as e:
        return _safe_error(e)


@app.function(image=image, secrets=[hf_secret], scaledown_window=SCALEDOWN_WINDOW_S, timeout=max(TIMEOUT_S, 900))
@modal.fastapi_endpoint(method="POST")
async def infer_stream(payload: dict[str, Any]):
    # REAL SSE STREAMING NOT VALIDATED: requires AsyncLLMEngine/vLLM streaming wiring for the
    # pinned version and authorized GPU runtime tests. Do not claim implemented.
    from fastapi.responses import JSONResponse
    return JSONResponse({
        "ok": False,
        "error": "streaming_not_validated",
        "fallback": "use POST /infer",
        "message": "SSE streaming requires authorized runtime validation of vLLM async/LoRA streaming for this image.",
    }, status_code=501)
