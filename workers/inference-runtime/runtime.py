import hashlib
import os
from pathlib import Path
from threading import Lock
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="AXYRON ATOMIC Private Inference Runtime", version="1.0.0")
_model_lock = Lock()
_model = None
_tokenizer = None
_ready = False
_load_error = None

MODEL_REF = os.getenv("AXYRON_MODEL_REF", "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE")
MODEL_REVISION = os.getenv("AXYRON_MODEL_REVISION", "main")
MODEL_CACHE = Path(os.getenv("AXYRON_MODEL_CACHE", "/models"))
MAX_TOKENS = int(os.getenv("MAX_TOKENS_HARD", "2048"))
CONTEXT_LENGTH = int(os.getenv("AXYRON_MODEL_CONTEXT_LENGTH", "131072"))
EXPECTED_SHA256 = os.getenv("AXYRON_MODEL_SHA256", "").strip().lower()
PRODUCTION = os.getenv("APP_ENV", os.getenv("NODE_ENV", "")).lower() in {"prod", "production"}

class GenerateRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=24000)
    max_tokens: int = Field(default=256, ge=1, le=MAX_TOKENS)
    temperature: float = Field(default=0.7, ge=0.0, le=2.0)

class GenerateResponse(BaseModel):
    text: str
    model_ref: str
    revision: str
    model_sha256: str | None = None

def _validate_identity() -> None:
    if MODEL_REF != "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE":
        raise RuntimeError("unauthorized_model_ref")
    if PRODUCTION and (MODEL_REVISION == "main" or not MODEL_REVISION):
        raise RuntimeError("immutable_model_revision_required")
    if PRODUCTION and len(EXPECTED_SHA256) != 64:
        raise RuntimeError("authorized_model_sha256_required")
    if CONTEXT_LENGTH > 131072:
        raise RuntimeError("model_context_exceeds_verified_limit")
    if MAX_TOKENS > 2048:
        raise RuntimeError("max_tokens_exceeds_platform_limit")

def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()

def _verify_local_artifact(path: Path) -> None:
    if not path.is_file():
        return
    if EXPECTED_SHA256 and _sha256(path) != EXPECTED_SHA256:
        raise RuntimeError("authorized_model_sha256_mismatch")

def load_model() -> None:
    global _model, _tokenizer, _ready, _load_error
    with _model_lock:
        if _ready:
            return
        try:
            _validate_identity()
            from huggingface_hub import snapshot_download
            from transformers import AutoModelForCausalLM, AutoTokenizer
            MODEL_CACHE.mkdir(parents=True, exist_ok=True)
            local_path = Path(snapshot_download(
                repo_id=MODEL_REF,
                revision=MODEL_REVISION,
                cache_dir=str(MODEL_CACHE),
                allow_patterns=["config.json", "*.safetensors", "*.json", "*.py", "*.txt", "*.model"],
            ))
            root_artifact = local_path / "model.safetensors"
            if EXPECTED_SHA256:
                if not root_artifact.is_file():
                    raise RuntimeError("authorized_model_artifact_not_single_file")
                _verify_local_artifact(root_artifact)
            _tokenizer = AutoTokenizer.from_pretrained(
                str(local_path),
                trust_remote_code=True,
                local_files_only=True,
            )
            _model = AutoModelForCausalLM.from_pretrained(
                str(local_path),
                trust_remote_code=True,
                local_files_only=True,
                device_map="auto",
                torch_dtype="auto",
            )
            _model.eval()
            _ready = True
            _load_error = None
        except Exception as exc:
            _ready = False
            _load_error = str(exc)[:300]
            raise

@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "axyron-atomic-inference-runtime"}

@app.get("/ready")
def ready() -> dict[str, Any]:
    if not _ready:
        return {"ok": False, "ready": False, "error": _load_error or "model_not_loaded"}
    return {"ok": True, "ready": True, "model": {"ref": MODEL_REF, "revision": MODEL_REVISION, "sha256": EXPECTED_SHA256 or None}}

@app.post("/load")
def load() -> dict[str, Any]:
    try:
        load_model()
    except Exception as exc:
        raise HTTPException(status_code=503, detail="model_load_failed") from exc
    return {"ok": True, "ready": True, "model": {"ref": MODEL_REF, "revision": MODEL_REVISION}}

@app.post("/generate", response_model=GenerateResponse)
def generate(req: GenerateRequest) -> GenerateResponse:
    if not _ready or _model is None or _tokenizer is None:
        raise HTTPException(status_code=503, detail="model_not_ready")
    import torch
    inputs = _tokenizer(req.prompt, return_tensors="pt", truncation=True, max_length=CONTEXT_LENGTH)
    inputs = {k: v.to(_model.device) for k, v in inputs.items()}
    with torch.inference_mode():
        output = _model.generate(
            **inputs,
            max_new_tokens=req.max_tokens,
            do_sample=req.temperature > 0,
            temperature=req.temperature if req.temperature > 0 else 1.0,
            pad_token_id=_tokenizer.eos_token_id,
        )
    generated = output[0][inputs["input_ids"].shape[-1]:]
    text = _tokenizer.decode(generated, skip_special_tokens=True)
    return GenerateResponse(text=text, model_ref=MODEL_REF, revision=MODEL_REVISION, model_sha256=EXPECTED_SHA256 or None)

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.getenv("RUNTIME_HOST", "127.0.0.1"), port=int(os.getenv("RUNTIME_PORT", "8090")))
