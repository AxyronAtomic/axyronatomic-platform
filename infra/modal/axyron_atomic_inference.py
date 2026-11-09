"""
AXYRON ATOMIC 2 — Modal inference service (design/implementation scaffold).

VERIFIED MODEL FACTS (see docs/AXYRON_ATOMIC_2_AUDIT.md):
- HF repo: Korzadi/AXYRON-ATOMIC-2 (PEFT LoRA adapter, safetensors ~161MB)
- Base model: Qwen/Qwen2.5-7B-Instruct (text-generation, Qwen2Tokenizer)
- Tokenizer model_max_length declared as 131072; effective context depends on
  base, engine, KV cache, VRAM, and runtime config — NOT benchmark-verified here.

COMPATIBLE ENGINE (analysis): vLLM supports Qwen2 architectures and LoRA
adapters for text-generation; OpenAI-compatible serving is suitable for the
platform API. Exact LoRA serving flags/behavior must be validated against the
deployed vLLM version and model artifacts before production. Transformers+PEFT
is a fallback but typically lower throughput.

SAFETY / OPERATIONS:
- Uses Modal Secret `huggingface-secret` via modal.Secret.from_name(...).
  NEVER hardcode tokens. Do not commit secrets.
- Designed for serverless scale-to-zero (scaledown_window) and bounded runtime.
- This file is NOT deployed/executed by this repository workflow without
  explicit user authorization (deployment and GPU runs may incur cost).
- NOT a Stable Diffusion app.
"""
from __future__ import annotations

import json
import os
from typing import Any, AsyncIterator

import modal

APP_NAME = os.environ.get("AXYRON_MODAL_APP", "axyron-atomic-inference")
BASE_MODEL = os.environ.get("AXYRON_BASE_MODEL", "Qwen/Qwen2.5-7B-Instruct")
ADAPTER_REPO = os.environ.get("AXYRON_ADAPTER_REPO", "Korzadi/AXYRON-ATOMIC-2")
ADAPTER_REVISION = os.environ.get("AXYRON_ADAPTER_REVISION", "main")
# Conservative defaults; tune only after authorized benchmarking.
MAX_MODEL_LEN = int(os.environ.get("AXYRON_MAX_MODEL_LEN", "8192"))
MAX_TOKENS_DEFAULT = int(os.environ.get("AXYRON_MAX_TOKENS_DEFAULT", "512"))
MAX_TOKENS_HARD = int(os.environ.get("AXYRON_MAX_TOKENS_HARD", "2048"))
GPU = os.environ.get("AXYRON_MODAL_GPU", "A10G")
SCALEDOWN_WINDOW_S = int(os.environ.get("AXYRON_SCALEDOWN_WINDOW_S", "300"))
TIMEOUT_S = int(os.environ.get("AXYRON_TIMEOUT_S", "600"))

app = modal.App(APP_NAME)

hf_secret = modal.Secret.from_name("huggingface-secret")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git")
    .pip_install(
        "vllm>=0.6.0",
        "fastapi[standard]>=0.115.0",
        "huggingface_hub>=0.24.0",
        "transformers>=4.45.0",
        "peft>=0.13.0",
        "safetensors>=0.4.0",
    )
)

hf_cache = modal.Volume.from_name("axyron-hf-cache", create_if_missing=True)
vllm_cache = modal.Volume.from_name("axyron-vllm-cache", create_if_missing=True)


def _hf_token() -> str | None:
    # Modal secrets commonly inject HF_TOKEN / HUGGING_FACE_HUB_TOKEN.
    return os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN")


@app.cls(
    image=image,
    gpu=GPU,
    secrets=[hf_secret],
    volumes={"/cache/hf": hf_cache, "/cache/vllm": vllm_cache},
    scaledown_window=SCALEDOWN_WINDOW_S,
    timeout=TIMEOUT_S,
    # min_containers intentionally omitted to preserve scale-to-zero cost control.
)
class AxyronAtomicEngine:
    @modal.enter()
    def load(self) -> None:
        os.environ["HF_HOME"] = "/cache/hf"
        os.environ["HUGGINGFACE_HUB_CACHE"] = "/cache/hf"
        os.environ["VLLM_CACHE_ROOT"] = "/cache/vllm"
        token = _hf_token()
        # Import inside container.
        from vllm import LLM

        # NOTE: LoRA loading/flags vary by vLLM version. Validate before deploy.
        # This scaffold attempts base+LoRA pattern; if your vLLM build requires
        # different args, adjust here after authorized testing.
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
        self.adapter_repo = ADAPTER_REPO
        self.adapter_revision = ADAPTER_REVISION
        self._token = token

    def _clamp_max_tokens(self, n: Any) -> int:
        try:
            v = int(n)
        except Exception:
            v = MAX_TOKENS_DEFAULT
        return max(1, min(v, MAX_TOKENS_HARD))

    @modal.method()
    def generate(self, prompt: str, max_tokens: int = MAX_TOKENS_DEFAULT, temperature: float = 0.2) -> dict[str, Any]:
        from vllm import SamplingParams
        from vllm.lora.request import LoRARequest

        prompt = (prompt or "")[: int(os.environ.get("AXYRON_MAX_PROMPT_CHARS", "24000"))]
        params = SamplingParams(temperature=max(0.0, min(float(temperature), 2.0)), max_tokens=self._clamp_max_tokens(max_tokens))
        # LoRARequest(name, id, local_path_or_hf_repo)
        lora = LoRARequest("axyron-atomic-2", 1, self.adapter_repo)
        outputs = self.llm.generate([prompt], sampling_params=params, lora_request=lora)
        text = outputs[0].outputs[0].text if outputs and outputs[0].outputs else ""
        usage = {
            "prompt_tokens": len(outputs[0].prompt_token_ids) if outputs else None,
            "completion_tokens": len(outputs[0].outputs[0].token_ids) if outputs and outputs[0].outputs else None,
        }
        return {"ok": True, "text": text, "usage": usage, "model": {"base": BASE_MODEL, "adapter": self.adapter_repo}}


@app.function(image=image, secrets=[hf_secret], scaledown_window=SCALEDOWN_WINDOW_S, timeout=TIMEOUT_S)
@modal.fastapi_endpoint(method="GET")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "axyron-atomic-inference",
        "status": "scaffold",
        "base_model": BASE_MODEL,
        "adapter_repo": ADAPTER_REPO,
        "gpu_target": GPU,
        "notes": "Not deployed by default. Requires authorized Modal deploy + GPU cost approval.",
    }


@app.function(image=image, secrets=[hf_secret], scaledown_window=SCALEDOWN_WINDOW_S, timeout=max(TIMEOUT_S, 900))
@modal.fastapi_endpoint(method="POST")
def infer(payload: dict[str, Any]) -> dict[str, Any]:
    if os.environ.get("AXYRON_ALLOW_INFERENCE", "false").lower() != "true":
        return {"ok": False, "error": "inference_disabled", "message": "Set AXYRON_ALLOW_INFERENCE=true only in authorized environments."}
    prompt = str(payload.get("prompt") or "")
    if not prompt:
        return {"ok": False, "error": "prompt_required"}
    engine = AxyronAtomicEngine()
    return engine.generate.remote(
        prompt=prompt,
        max_tokens=payload.get("max_tokens", MAX_TOKENS_DEFAULT),
        temperature=payload.get("temperature", 0.2),
    )


@app.function(image=image, secrets=[hf_secret], scaledown_window=SCALEDOWN_WINDOW_S, timeout=max(TIMEOUT_S, 900))
@modal.fastapi_endpoint(method="POST")
async def infer_stream(payload: dict[str, Any]):
    # Streaming scaffold: vLLM async streaming + SSE requires async engine wiring;
    # implement after authorized deployment validation for the chosen vLLM version.
    from fastapi.responses import JSONResponse
    return JSONResponse({"ok": False, "error": "streaming_not_validated", "message": "SSE streaming scaffold pending authorized vLLM runtime validation."}, status_code=501)
