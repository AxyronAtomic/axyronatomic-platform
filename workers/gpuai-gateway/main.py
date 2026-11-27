from __future__ import annotations

import hmac
import inspect
import json
import os
import shutil
import sys
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from gpuai_sdk.functions import function

MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE"
MODEL_REVISION = "30c4f931aebfecce1f567d19be4ef1aa69c2044c"
MODEL_NAME = "AxyronAtomic-v1.0-APEX-AEE"
CHECKPOINT_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578"
CHECKPOINT_RELATIVE = "checkpoints/1.5b-1500/generations/checkpoint-last.pt.43c30b0505114850970d22e311ff71dc.pt"
MANIFEST_RELATIVE = CHECKPOINT_RELATIVE + ".manifest.json"
TOKENIZER_RELATIVE = "data/domain/production_vocab/axyron_byte_bpe_32768.json"

_GPU_RUNTIME = None
_WARMUP_HANDLE = None
_READY_METADATA: dict[str, Any] | None = None
_READY_AT: float | None = None
_STATE_LOCK = threading.Lock()
_GPUAI_AUTH_LOCK = threading.Lock()
_GPUAI_AUTH_OK = False
_GPUAI_AUTH_CHECKED_AT = 0.0


class GenerateRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=128)
    prompt: str = Field(min_length=1, max_length=16_384)
    max_tokens: int = Field(default=128, ge=1, le=256)
    temperature: float = Field(default=0.7, gt=0.0, le=2.0)


def _available_host_memory_bytes() -> int:
    try:
        values = {}
        for line in Path("/proc/meminfo").read_text(encoding="ascii").splitlines():
            key, raw = line.split(":", 1)
            if key in {"MemTotal", "MemAvailable"}:
                values[key] = int(raw.strip().split()[0]) * 1024
        return values.get("MemAvailable", values.get("MemTotal", 0))
    except Exception:
        return 0


def _prepare_checkpoint(snapshot: Path, cache_root: Path) -> Path:
    source = snapshot / CHECKPOINT_RELATIVE
    manifest_source = snapshot / MANIFEST_RELATIVE
    if not source.is_file() or not manifest_source.is_file():
        raise RuntimeError("authorized_checkpoint_or_manifest_missing")
    manifest = json.loads(manifest_source.read_text(encoding="utf-8"))
    if manifest.get("checkpoint_sha256") != CHECKPOINT_SHA256:
        raise RuntimeError("checkpoint_manifest_digest_mismatch")
    if manifest.get("global_step") != 1250:
        raise RuntimeError("authorized_checkpoint_step_mismatch")

    store = cache_root / "checkpoint-store"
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
        os.link(source, generation_path, follow_symlinks=True)
    except OSError as exc:
        raise RuntimeError("checkpoint_cache_hardlink_failed") from exc

    relative_target = f".checkpoint-last.pt.generations/{generation_name}"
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


torch_wheel = (
    "torch @ https://download.pytorch.org/whl/cu128/"
    "torch-2.11.0%2Bcu128-cp311-cp311-manylinux_2_28_x86_64.whl"
)

@function(
    min_vram_gb=24,
    pip=["huggingface_hub==1.2.3", torch_wheel],
    secrets=["HF_TOKEN"],
    timeout=1800,
    idle_timeout=60,
    max_concurrency=1,
    max_price_per_hour=1.0,
)
def axyron_native_inference(action: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    global _GPU_RUNTIME
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("cuda_device_unavailable")
    device = torch.cuda.current_device()
    gpu = torch.cuda.get_device_properties(device)
    if int(gpu.total_memory) < 24 * 1024**3:
        raise RuntimeError("gpu_vram_below_24_gib")
    if _available_host_memory_bytes() < 40 * 1024**3:
        raise RuntimeError("host_available_memory_below_40_gib_for_checkpoint_deserialization")

    if _GPU_RUNTIME is None:
        from huggingface_hub import snapshot_download

        cache_root = Path("/tmp/axyron-model-cache")
        cache_root.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(cache_root).free < 24 * 1024**3:
            raise RuntimeError("local_disk_below_24_gib_for_native_checkpoint")

        snapshot = Path(snapshot_download(
            repo_id=MODEL_REF,
            revision=MODEL_REVISION,
            token=os.environ.get("HF_TOKEN") or None,
            cache_dir=str(cache_root / "hf-cache"),
            allow_patterns=[
                "training/native/atomic_native/*.py",
                CHECKPOINT_RELATIVE,
                MANIFEST_RELATIVE,
                TOKENIZER_RELATIVE,
            ],
        ))
        checkpoint = _prepare_checkpoint(snapshot, cache_root)
        native_root = snapshot / "training" / "native"
        if not (native_root / "atomic_native" / "http_runtime.py").is_file():
            raise RuntimeError("native_inference_package_missing_at_pinned_revision")
        sys.path.insert(0, str(native_root))
        from atomic_native.config import MODEL_NAME as NATIVE_MODEL_NAME
        from atomic_native.http_runtime import InferenceRuntime

        if NATIVE_MODEL_NAME != MODEL_NAME:
            raise RuntimeError("native_model_name_mismatch")
        loaded = InferenceRuntime(
            checkpoint=str(checkpoint),
            tokenizer_path=str(snapshot / TOKENIZER_RELATIVE),
            device="cuda",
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
        _GPU_RUNTIME = loaded

    runtime_metadata = _GPU_RUNTIME.metadata
    identity = {
        "ref": MODEL_REF,
        "revision": MODEL_REVISION,
        "sha256": runtime_metadata["checkpoint_sha256"],
    }
    if action == "warmup":
        return {
            "model": identity,
            "checkpoint": {
                "step": int(runtime_metadata["step"]),
                "integrity_verified": bool(runtime_metadata["integrity_verified"]),
                "authenticity_verified": bool(runtime_metadata["authenticity_verified"]),
            },
            "runtime": {
                "device": runtime_metadata["device"],
                "gpu": str(gpu.name),
                "vram_gib": round(int(gpu.total_memory) / (1024**3), 2),
            },
        }
    if action != "generate":
        raise ValueError("unsupported_gpu_function_action")
    if not isinstance(payload, dict):
        raise ValueError("generation_payload_required")
    result = _GPU_RUNTIME.generate(payload)
    return {
        "model": identity,
        "text": result["text"],
        "provenance": result.get("provenance", {}),
        "runtime": result.get("runtime", {}),
    }


try:
    print(json.dumps({
        "event": "gpuai_sdk_function_shape",
        "decorator_signature": str(inspect.signature(function)),
        "function_type": type(axyron_native_inference).__name__,
        "function_attribute_names": sorted(vars(axyron_native_inference).keys()),
    }))
except Exception as exc:
    print(json.dumps({"event": "gpuai_sdk_function_shape_failed", "errorType": type(exc).__name__}))


app = FastAPI(title="AXYRON ATOMIC GPU.ai Gateway", version="1.0.0")


def _authorize(authorization: str | None) -> None:
    token = os.getenv("AXYRON_RUNTIME_BEARER_TOKEN", "").strip()
    if len(token) < 32:
        raise HTTPException(status_code=503, detail="runtime_auth_not_configured")
    expected = "Bearer " + token
    supplied = authorization or ""
    if not hmac.compare_digest(supplied.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="unauthorized")


def _verify_gpuai_api_key() -> bool:
    global _GPUAI_AUTH_OK, _GPUAI_AUTH_CHECKED_AT
    with _GPUAI_AUTH_LOCK:
        if time.time() - _GPUAI_AUTH_CHECKED_AT < 60:
            return _GPUAI_AUTH_OK
        key = os.getenv("GPUAI_API_KEY", "").strip()
        if not key or key.startswith("${{"):
            _GPUAI_AUTH_OK = False
            _GPUAI_AUTH_CHECKED_AT = time.time()
            return False
        try:
            import gpuai_sdk
            config = gpuai_sdk.Configuration(host="https://api.gpu.ai/v1", access_token=key)
            with gpuai_sdk.ApiClient(config) as client:
                gpuai_sdk.SshKeysApi(client).list_ssh_keys(limit=1)
            _GPUAI_AUTH_OK = True
        except Exception as exc:
            print(json.dumps({
                "level": "error",
                "event": "gpuai_api_key_auth_failed",
                "errorType": type(exc).__name__,
            }))
            _GPUAI_AUTH_OK = False
        _GPUAI_AUTH_CHECKED_AT = time.time()
        return _GPUAI_AUTH_OK


def _gpu_function():
    return axyron_native_inference


def _handle_status(handle: Any) -> str:
    status = handle.status()
    if isinstance(status, dict):
        status = status.get("stage", status.get("status", "unknown"))
    return str(status).lower().split(".")[-1]


def _start_warmup() -> None:
    global _WARMUP_HANDLE, _READY_METADATA, _READY_AT
    with _STATE_LOCK:
        if _WARMUP_HANDLE is None:
            _READY_METADATA = None
            _READY_AT = None
            try:
                _WARMUP_HANDLE = _gpu_function().spawn("warmup", {})
            except Exception as exc:
                print(json.dumps({
                    "level": "error",
                    "event": "gpu_function_spawn_failed",
                    "errorType": type(exc).__name__,
                }))
                raise


def _readiness() -> dict[str, Any]:
    global _WARMUP_HANDLE, _READY_METADATA, _READY_AT
    with _STATE_LOCK:
        if _READY_METADATA is not None and _READY_AT is not None and time.monotonic() - _READY_AT > 30:
            _READY_METADATA = None
            _READY_AT = None
        handle = _WARMUP_HANDLE
        ready = _READY_METADATA
    if ready is not None:
        return {"ok": True, "ready": True, **ready}
    if handle is None:
        try:
            _start_warmup()
        except Exception:
            return {"ok": True, "ready": False, "error": "gpu_function_start_failed"}
        return {"ok": True, "ready": False, "error": "model_loading"}
    try:
        status = _handle_status(handle)
    except Exception:
        return {"ok": True, "ready": False, "error": "model_loading"}
    if status in {"succeeded", "success", "completed"}:
        try:
            metadata = handle.result(timeout=5)
        except Exception:
            with _STATE_LOCK:
                _WARMUP_HANDLE = None
                _READY_METADATA = None
                _READY_AT = None
            return {"ok": True, "ready": False, "error": "model_load_failed"}
        with _STATE_LOCK:
            _READY_METADATA = metadata
            _READY_AT = time.monotonic()
            _WARMUP_HANDLE = None
        return {"ok": True, "ready": True, **metadata}
    if status in {"failed", "timed_out", "cancelled", "canceled"}:
        with _STATE_LOCK:
            _WARMUP_HANDLE = None
            _READY_METADATA = None
            _READY_AT = None
        return {"ok": True, "ready": False, "error": "model_load_failed"}
    return {"ok": True, "ready": False, "error": "model_loading"}


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "axyron-atomic-gpuai-gateway"}


@app.get("/health/auth")
def health_auth(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    key_configured = bool(os.getenv("GPUAI_API_KEY", "").strip())
    if not key_configured:
        raise HTTPException(status_code=503, detail="gpuai_api_key_not_configured")
    if not _verify_gpuai_api_key():
        raise HTTPException(status_code=503, detail="gpuai_api_key_auth_failed")
    return {"ok": True, "gpu_api_key_configured": True, "gpu_api_key_authenticated": True}


@app.get("/ready")
def ready(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    return _readiness()


@app.post("/load")
def load(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    return _readiness()


@app.post("/generate")
def generate(req: GenerateRequest, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    state = _readiness()
    if not state.get("ready"):
        raise HTTPException(status_code=503, detail="model_not_ready")
    payload = {
        "request_id": req.request_id,
        "model": MODEL_NAME,
        "prompt": req.prompt,
        "max_new_tokens": req.max_tokens,
        "temperature": req.temperature,
    }
    try:
        result = _gpu_function().remote("generate", payload)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="gpu_inference_unavailable") from exc
    finally:
        global _READY_METADATA, _READY_AT, _WARMUP_HANDLE
        with _STATE_LOCK:
            _READY_METADATA = None
            _READY_AT = None
            _WARMUP_HANDLE = None
    model = result.get("model") or {}
    if model.get("ref") != MODEL_REF or model.get("revision") != MODEL_REVISION or model.get("sha256") != CHECKPOINT_SHA256:
        raise HTTPException(status_code=503, detail="gpu_runtime_model_identity_mismatch")
    if not isinstance(result.get("text"), str) or not result["text"].strip():
        raise HTTPException(status_code=500, detail="gpu_runtime_invalid_generation_result")
    return {
        "text": result["text"],
        "model_ref": model["ref"],
        "revision": model["revision"],
        "model_sha256": model["sha256"],
        "provenance": result.get("provenance", {}),
        "runtime": result.get("runtime", {}),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8090")))
