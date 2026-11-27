from __future__ import annotations

import hashlib
import hmac
import os
import re
import sys
import threading
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="AXYRON ATOMIC Native Checkpoint Runtime", version="2.0.0")

MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE"
MODEL_REVISION = os.getenv("AXYRON_MODEL_REVISION", "").strip()
CHECKPOINT_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578"
CHECKPOINT_RELATIVE = "checkpoints/1.5b-1500/generations/checkpoint-last.pt.43c30b0505114850970d22e311ff71dc.pt"
MANIFEST_RELATIVE = CHECKPOINT_RELATIVE + ".manifest.json"
TOKENIZER_RELATIVE = "data/domain/production_vocab/axyron_byte_bpe_32768.json"
MODEL_CACHE = Path(os.getenv("AXYRON_MODEL_CACHE", "/models"))
RUNTIME_TOKEN = os.getenv("AXYRON_RUNTIME_BEARER_TOKEN", "").strip()
DEVICE = os.getenv("AXYRON_INFERENCE_DEVICE", "cuda").strip()
MAX_TOKENS = int(os.getenv("MAX_TOKENS_HARD", "256"))

_runtime = None
_load_error: str | None = None
_loading = False
_lock = threading.Lock()


class GenerateRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=128)
    prompt: str = Field(min_length=1, max_length=16_384)
    max_tokens: int = Field(default=128, ge=1, le=256)
    temperature: float = Field(default=0.7, gt=0.0, le=2.0)


def _authorize(authorization: str | None) -> None:
    if not RUNTIME_TOKEN or len(RUNTIME_TOKEN) < 32:
        raise HTTPException(status_code=503, detail="runtime_auth_not_configured")
    expected = "Bearer " + RUNTIME_TOKEN
    supplied = authorization or ""
    if not hmac.compare_digest(supplied.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="unauthorized")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _require_immutable_revision() -> str:
    if not re.fullmatch(r"[0-9a-f]{40}", MODEL_REVISION):
        raise RuntimeError("AXYRON_MODEL_REVISION_must_be_a_40_character_HF_commit_SHA")
    if len(RUNTIME_TOKEN) < 32:
        raise RuntimeError("AXYRON_RUNTIME_BEARER_TOKEN_must_be_at_least_32_characters")
    if DEVICE != "cuda":
        raise RuntimeError("production_native_checkpoint_runtime_requires_cuda")
    return MODEL_REVISION


def _prepare_checkpoint(snapshot: Path) -> Path:
    source = snapshot / CHECKPOINT_RELATIVE
    manifest_source = snapshot / MANIFEST_RELATIVE
    if not source.is_file() or not manifest_source.is_file():
        raise RuntimeError("authorized_checkpoint_or_manifest_missing")
    import json
    manifest = json.loads(manifest_source.read_text(encoding="utf-8"))
    if manifest.get("checkpoint_sha256") != CHECKPOINT_SHA256:
        raise RuntimeError("checkpoint_manifest_digest_mismatch")
    if manifest.get("global_step") != 1250:
        raise RuntimeError("authorized_checkpoint_step_mismatch")

    store = MODEL_CACHE / "checkpoint-store"
    generations = store / ".checkpoint-last.pt.generations"
    generations.mkdir(parents=True, exist_ok=True)
    generation_name = Path(CHECKPOINT_RELATIVE).name
    generation_path = generations / generation_name
    generation_manifest = Path(str(generation_path) + ".manifest.json")
    pointer = store / "checkpoint-last.pt"

    if generation_path.exists():
        generation_path.unlink()
    if generation_manifest.exists():
        generation_manifest.unlink()
    try:
        # The Hub cache and generation store share /models. Hard-link the
        # verified blob instead of copying an 18 GB checkpoint a second time.
        os.link(source, generation_path, follow_symlinks=True)
    except OSError as exc:
        raise RuntimeError("checkpoint_cache_hardlink_failed") from exc
    relative_target = f".checkpoint-last.pt.generations/{generation_name}"
    # The native reader treats files under a generation directory as published
    # generations and requires this marker in the sidecar manifest. The HF
    # artifact manifest records the same checkpoint digest and target path but
    # intentionally omits the local-store publication marker.
    manifest["publication_format"] = "atomic-checkpoint-generation-v1"
    if manifest.get("checkpoint_file") != relative_target:
        raise RuntimeError("checkpoint_manifest_generation_pointer_mismatch")
    generation_manifest.write_text(
        json.dumps(manifest, sort_keys=True, separators=(",", ":")),
        encoding="utf-8",
    )
    if pointer.is_symlink() or pointer.exists():
        pointer.unlink()
    pointer.symlink_to(relative_target)
    return pointer


def load_model() -> None:
    global _runtime, _load_error, _loading
    with _lock:
        if _runtime is not None:
            return
        if _loading:
            return
        _loading = True
    try:
        revision = _require_immutable_revision()
        from huggingface_hub import snapshot_download
        snapshot = Path(snapshot_download(
            repo_id=MODEL_REF,
            revision=revision,
            token=os.getenv("HF_TOKEN") or None,
            cache_dir=str(MODEL_CACHE / "hf-cache"),
            allow_patterns=[
                "training/native/atomic_native/*.py",
                CHECKPOINT_RELATIVE,
                MANIFEST_RELATIVE,
                TOKENIZER_RELATIVE,
            ],
        ))
        checkpoint = _prepare_checkpoint(snapshot)
        native_root = snapshot / "training" / "native"
        if not (native_root / "atomic_native" / "http_runtime.py").is_file():
            raise RuntimeError("native_inference_package_missing_at_pinned_revision")
        sys.path.insert(0, str(native_root))
        from atomic_native.http_runtime import InferenceRuntime
        tokenizer_path = snapshot / TOKENIZER_RELATIVE
        loaded = InferenceRuntime(
            checkpoint=str(checkpoint),
            tokenizer_path=str(tokenizer_path),
            device=DEVICE,
            max_concurrency=1,
            max_new_tokens=256,
        )
        metadata = loaded.metadata
        if metadata.get("checkpoint_sha256") != CHECKPOINT_SHA256:
            raise RuntimeError("loaded_checkpoint_identity_mismatch")
        if int(metadata.get("step", -1)) != 1250:
            raise RuntimeError("loaded_checkpoint_step_mismatch")
        if not metadata.get("integrity_verified"):
            raise RuntimeError("checkpoint_integrity_not_verified")
        with _lock:
            _runtime = loaded
            _load_error = None
    except Exception as exc:
        with _lock:
            _runtime = None
            _load_error = f"{type(exc).__name__}:{exc}"[:300]
        raise
    finally:
        with _lock:
            _loading = False


def _load_background() -> None:
    try:
        load_model()
    except Exception:
        # The detailed error is kept private; /ready exposes a stable code only.
        return


@app.on_event("startup")
def startup() -> None:
    threading.Thread(target=_load_background, name="axyron-model-loader", daemon=True).start()


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "axyron-atomic-native-inference-runtime"}


@app.get("/ready")
def ready(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    with _lock:
        loaded = _runtime
        error = _load_error
        loading = _loading
    if loaded is None:
        return {"ok": False, "ready": False, "error": "model_loading" if loading else (error or "model_not_loaded")}
    return {
        "ok": True,
        "ready": True,
        "model": {"ref": MODEL_REF, "revision": MODEL_REVISION, "sha256": CHECKPOINT_SHA256},
        "checkpoint": {"step": 1250, "integrity_verified": True, "authenticity_verified": False},
    }


@app.post("/load")
def load(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    try:
        load_model()
    except Exception as exc:
        raise HTTPException(status_code=503, detail="native_checkpoint_load_failed") from exc
    return {"ok": True, "ready": _runtime is not None}


@app.post("/generate")
def generate(req: GenerateRequest, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    with _lock:
        loaded = _runtime
    if loaded is None:
        raise HTTPException(status_code=503, detail="model_not_ready")
    try:
        prompt_tokens = len(loaded.tokenizer.encode(req.prompt))
        context_limit = int(loaded.model.config.context_length)
        if prompt_tokens < 1 or prompt_tokens >= context_limit:
            raise ValueError("prompt_exceeds_current_native_context_window")
        effective_max_tokens = min(req.max_tokens, context_limit - prompt_tokens)
        result = loaded.generate({
            "request_id": req.request_id,
            "model": "AxyronAtomic-v1.0-APEX-AEE",
            "prompt": req.prompt,
            "max_new_tokens": effective_max_tokens,
            "temperature": req.temperature,
        })
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail="inference_failed") from exc
    return {
        "text": result["text"],
        "model_ref": MODEL_REF,
        "revision": MODEL_REVISION,
        "model_sha256": CHECKPOINT_SHA256,
        "provenance": result.get("provenance", {}),
        "runtime": result.get("runtime", {}),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.getenv("RUNTIME_HOST", "0.0.0.0"), port=int(os.getenv("RUNTIME_PORT", "8090")))
