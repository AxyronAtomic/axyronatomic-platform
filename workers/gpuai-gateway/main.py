from __future__ import annotations

import hmac
import hashlib
import json
import math
import os
import re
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
_READY_BILLING: dict[str, Any] | None = None
_STATE_LOCK = threading.Lock()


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

    if generation_path.exists() or generation_path.is_symlink():
        generation_path.unlink()
    if generation_manifest.exists() or generation_manifest.is_symlink():
        generation_manifest.unlink()
    try:
        # snapshot_download may expose cached files as symlinks. os.link(...,
        # follow_symlinks=True) is not reliable across Linux/filesystem
        # combinations for that case, so resolve the immutable file first.
        source_file = source.resolve(strict=True)
        if not source_file.is_file():
            raise OSError("checkpoint_source_not_regular")
        os.link(source_file, generation_path)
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
    gpu="a100_80gb",
    min_vram_gb=80,
    pip=["huggingface_hub==1.2.3", torch_wheel],
    timeout=1800,
    idle_timeout=60,
    max_concurrency=1,
    max_price_per_hour=2.0,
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
    if _available_host_memory_bytes() < 24 * 1024**3:
        raise RuntimeError("host_available_memory_below_24_gib_for_checkpoint_deserialization")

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


# gpuai-sdk 0.4.3 does not expose the documented secrets= decorator argument.
# Its version-spec payload accepts the same field, so add it at the SDK boundary.
_original_function_spec = axyron_native_inference._spec


def _function_spec_with_secrets(bundle: bytes) -> dict[str, Any]:
    spec = _original_function_spec(bundle)
    spec["secrets"] = ["HF_TOKEN"]
    unsigned_spec = {key: value for key, value in spec.items() if key != "content_hash"}
    spec["content_hash"] = hashlib.sha256(
        json.dumps(unsigned_spec, sort_keys=True).encode("utf-8")
    ).hexdigest()
    return spec


axyron_native_inference._spec = _function_spec_with_secrets
print(json.dumps({
    "event": "gpuai_function_secrets_bound",
    "secret_names": ["HF_TOKEN"],
    "sdk_version": "0.4.3",
}))


app = FastAPI(title="AXYRON ATOMIC GPU.ai Gateway", version="1.0.0")


def _authorize(authorization: str | None) -> None:
    token = os.getenv("AXYRON_RUNTIME_BEARER_TOKEN", "").strip()
    if len(token) < 32:
        raise HTTPException(status_code=503, detail="runtime_auth_not_configured")
    expected = "Bearer " + token
    supplied = authorization or ""
    if not hmac.compare_digest(supplied.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="unauthorized")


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
                handle = _WARMUP_HANDLE
                handle_attributes = list(vars(handle).keys()) if hasattr(handle, "__dict__") else []
                print(json.dumps({
                    "event": "gpu_function_run_started",
                    "handleType": type(handle).__name__,
                    "handleAttributeNames": handle_attributes,
                    "runId": getattr(handle, "run_id", getattr(handle, "_run_id", None)),
                    "functionId": getattr(handle, "function_id", getattr(handle, "_function_id", None)),
                }))
            except Exception as exc:
                print(json.dumps({
                    "level": "error",
                    "event": "gpu_function_spawn_failed",
                    "errorType": type(exc).__name__,
                }))
                raise


def _redact_log_value(value: Any) -> str:
    text_value = value if isinstance(value, str) else json.dumps(value, default=str)
    for name in ("GPUAI_API_KEY", "AXYRON_RUNTIME_BEARER_TOKEN"):
        secret = os.getenv(name, "").strip()
        if secret:
            text_value = text_value.replace(secret, "[REDACTED]")
    text_value = re.sub(r"(gpuai_live_|hf_)[A-Za-z0-9_-]+", r"\1[REDACTED]", text_value)
    return text_value[:800]


def _function_run_billing(handle: Any) -> dict[str, Any]:
    info: Any = {}
    try:
        candidate = handle.info()
        if isinstance(candidate, dict):
            info = candidate
    except Exception as exc:
        print(json.dumps({
            "level": "warn",
            "event": "gpu_function_billing_info_unavailable",
            "errorType": type(exc).__name__,
        }))
    try:
        cost_usd = float(info.get("cost_usd"))
        if not math.isfinite(cost_usd) or cost_usd < 0:
            cost_usd = None
    except (TypeError, ValueError):
        cost_usd = None
    raw_run_id = (
        getattr(handle, "run_id", None)
        or getattr(handle, "_run_id", None)
        or info.get("run_id")
        or info.get("id")
    )
    run_id = str(raw_run_id)[:128] if raw_run_id is not None else None
    raw_instance_id = info.get("instance_id")
    instance_id = str(raw_instance_id)[:128] if raw_instance_id is not None else None
    if cost_usd is None:
        print(json.dumps({
            "level": "warn",
            "event": "gpu_function_cost_unmeasured",
            "runId": run_id,
            "infoKeys": sorted(str(key) for key in info.keys())[:40],
        }))
    return {"cost_usd": cost_usd, "run_id": run_id, "instance_id": instance_id, "measured": cost_usd is not None}


def _log_failed_function_run(handle: Any, status: str) -> None:
    info: Any = None
    logs: Any = None
    try:
        info = handle.info()
    except Exception as exc:
        info = {"info_error_type": type(exc).__name__}
    try:
        logs = handle.logs()
    except Exception as exc:
        logs = [{"logs_error_type": type(exc).__name__}]
    if isinstance(logs, list):
        logs = [_redact_log_value(line) for line in logs[-20:]]
    print(json.dumps({
        "level": "error",
        "event": "gpu_function_run_failed",
        "status": status,
        "info": _redact_log_value(info),
        "log_tail": logs,
    }))

def _readiness() -> dict[str, Any]:
    global _WARMUP_HANDLE, _READY_METADATA, _READY_AT, _READY_BILLING
    with _STATE_LOCK:
        if _READY_METADATA is not None and _READY_AT is not None and time.monotonic() - _READY_AT > 30:
            _READY_METADATA = None
            _READY_AT = None
            _READY_BILLING = None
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
        except Exception as exc:
            print(json.dumps({
                "level": "error",
                "event": "gpu_function_result_failed",
                "errorType": type(exc).__name__,
                "error": _redact_log_value(str(exc)),
            }))
            _log_failed_function_run(handle, "result_error")
            with _STATE_LOCK:
                _WARMUP_HANDLE = None
                _READY_METADATA = None
                _READY_AT = None
            return {"ok": True, "ready": False, "error": "model_load_failed"}
        warmup_billing = _function_run_billing(handle)
        with _STATE_LOCK:
            _READY_METADATA = metadata
            _READY_AT = time.monotonic()
            _READY_BILLING = warmup_billing
            _WARMUP_HANDLE = None
        return {"ok": True, "ready": True, **metadata}
    if status in {"failed", "timed_out", "cancelled", "canceled"}:
        _log_failed_function_run(handle, status)
        with _STATE_LOCK:
            _WARMUP_HANDLE = None
            _READY_METADATA = None
            _READY_AT = None
        return {"ok": True, "ready": False, "error": "model_load_failed"}
    return {"ok": True, "ready": False, "error": "model_loading"}


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "axyron-atomic-gpuai-gateway", "buildRevision": "4f9ba9d2a4ac45de80fedba7e1aa483d0499b0ad"}


@app.get("/health/auth")
def health_auth(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    if not os.getenv("GPUAI_API_KEY", "").strip():
        raise HTTPException(status_code=503, detail="gpuai_api_key_not_configured")
    return {"ok": True, "gpu_api_key_configured": True}


@app.post("/health/function-deploy")
def function_deploy(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorize(authorization)
    if not os.getenv("GPUAI_API_KEY", "").strip():
        raise HTTPException(status_code=503, detail="gpuai_api_key_not_configured")
    try:
        version_id = axyron_native_inference.deploy()
    except Exception as exc:
        print(json.dumps({
            "level": "error",
            "event": "gpu_function_deploy_failed",
            "errorType": type(exc).__name__,
        }))
        raise HTTPException(status_code=503, detail="gpu_function_deploy_failed") from exc
    deployed = getattr(axyron_native_inference, "_deployed", None)
    function_id = deployed[0] if isinstance(deployed, tuple) and len(deployed) > 0 else None
    deployed_version_id = deployed[1] if isinstance(deployed, tuple) and len(deployed) > 1 else None
    version_id = version_id or deployed_version_id
    print(json.dumps({
        "event": "gpu_function_registered",
        "functionId": function_id,
        "functionVersionId": version_id,
        "secretNames": ["HF_TOKEN"],
        "sdkFunctionType": type(axyron_native_inference).__name__,
    }))
    return {
        "ok": True,
        "function_id": function_id,
        "function_version_id": version_id,
        "deployed_version_id": deployed_version_id,
        "secret_names": ["HF_TOKEN"],
        "recent_runs": [],
        "run_diagnostics_error": "run_list_not_exposed_by_sdk",
        "run_response_type": None,
        "run_response_keys": [],
        "run_response_sample": None,
        "client_type": None,
        "client_methods": [],
        "run_handle_type": None,
        "run_handle_methods": [],
    }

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
    global _READY_BILLING
    with _STATE_LOCK:
        warmup_billing = _READY_BILLING
    try:
        handle = _gpu_function().spawn("generate", payload)
        result = handle.result(timeout=600)
    except Exception as exc:
        if "handle" in locals():
            _log_failed_function_run(handle, "generation_error")
        raise HTTPException(status_code=503, detail="gpu_inference_unavailable") from exc
    finally:
        global _READY_METADATA, _READY_AT, _WARMUP_HANDLE
        with _STATE_LOCK:
            _READY_METADATA = None
            _READY_AT = None
            _READY_BILLING = None
            _WARMUP_HANDLE = None
    model = result.get("model") or {}
    if model.get("ref") != MODEL_REF or model.get("revision") != MODEL_REVISION or model.get("sha256") != CHECKPOINT_SHA256:
        raise HTTPException(status_code=503, detail="gpu_runtime_model_identity_mismatch")
    if not isinstance(result.get("text"), str) or not result["text"].strip():
        raise HTTPException(status_code=500, detail="gpu_runtime_invalid_generation_result")
    generation_billing = _function_run_billing(handle)
    warmup_billing = warmup_billing or {"cost_usd": None, "run_id": None, "measured": False}
    return {
        "text": result["text"],
        "model_ref": model["ref"],
        "revision": model["revision"],
        "model_sha256": model["sha256"],
        "provenance": result.get("provenance", {}),
        "runtime": result.get("runtime", {}),
        "billing": {
            "provider": "gpu.ai",
            "source": "gpuai_function_run",
            "cost_usd": generation_billing["cost_usd"],
            "run_id": generation_billing["run_id"],
            "warmup_cost_usd": warmup_billing["cost_usd"],
            "warmup_run_id": warmup_billing["run_id"],
            "instance_id": generation_billing["instance_id"],
            "warmup_instance_id": warmup_billing["instance_id"],
            "measured": generation_billing["measured"] and warmup_billing["measured"],
        },
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8090")))
