"""Parameter accounting, cross-verification and reproducible reports.

This module never invents counts. It reports three independent sources:
1) CONFIGURED: AtomicModelConfig mathematical accounting.
2) INSTANTIATED: real PyTorch modules built from the config.
3) CHECKPOINT_VERIFIED: tensors present in a compatible checkpoint.

Statuses are explicit and conservative. A checkpoint is not verified when
shapes, keys, config hash or totals disagree.
"""
from __future__ import annotations

from dataclasses import asdict
from datetime import datetime, timezone
import hashlib
import json
import os
from typing import Any

from .config import AtomicModelConfig, sha256_text, stable_json

STATUS_CONFIGURED = "CONFIGURED"
STATUS_INSTANTIATED = "INSTANTIATED"
STATUS_CHECKPOINT_VERIFIED = "CHECKPOINT_VERIFIED"
STATUS_UNVERIFIED = "UNVERIFIED"
VERIFICATION_STATUSES = (
    STATUS_CONFIGURED,
    STATUS_INSTANTIATED,
    STATUS_CHECKPOINT_VERIFIED,
    STATUS_UNVERIFIED,
)

COMPONENT_KEYS = (
    "embeddings",
    "attention",
    "dense_feed_forward",
    "normalization",
    "moe_router",
    "routed_experts",
    "shared_experts",
    "lm_head",
    "other",
)

MODEL_ID = "AxyronAtomic-v1.0-APEX-AEE"
REPORT_FORMAT = "axyron-parameter-intelligence-report-v1"


def _now_utc() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sha256_file(path: str) -> str | None:
    if not path or not os.path.exists(path):
        return None
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _empty_components() -> dict[str, int]:
    return {k: 0 for k in COMPONENT_KEYS}


def _component_for_name(name: str) -> str:
    n = name.lower()
    if n.endswith("token_embedding.weight") or ".token_embedding.weight" in n or n == "token_embedding.weight":
        return "embeddings"
    if n.endswith("position_embedding.weight") or ".position_embedding.weight" in n or n == "position_embedding.weight":
        return "embeddings"
    if ".attn." in n or n.startswith("attn."):
        return "attention"
    if ".norm" in n or n.startswith("norm") or "final_norm" in n:
        return "normalization"
    if ".ff.router." in n or n.endswith(".router.weight") or n.endswith(".router.bias"):
        return "moe_router"
    if ".ff.routed_experts." in n or ".routed_experts." in n:
        return "routed_experts"
    if ".ff.shared_experts." in n or ".shared_experts." in n:
        return "shared_experts"
    if ".ff." in n or n.startswith("ff."):
        return "dense_feed_forward"
    if n.endswith("lm_head.weight") or n == "lm_head.weight":
        return "lm_head"
    return "other"


def _tensor_numel(shape: Any) -> int:
    if shape is None:
        return 0
    if hasattr(shape, "numel"):
        return int(shape.numel())
    if isinstance(shape, (list, tuple)):
        total = 1
        for d in shape:
            total *= int(d)
        return int(total)
    raise TypeError(f"unsupported_shape:{type(shape)!r}")


def config_parameter_breakdown(config: AtomicModelConfig) -> dict[str, Any]:
    config.validate()
    d = int(config.d_model)
    v = int(config.vocab_size)
    n_layers = int(config.n_layers)
    norm_per = (2 * d) if config.norm_type == "layernorm" else d
    pos = 0 if config.position_encoding == "rope" else int(config.effective_max_context_length) * d
    embeddings = v * d + pos
    k = int(config.effective_n_kv_heads)
    head_dim = int(config.head_dim)
    qkv = d * (int(config.n_heads) * head_dim + 2 * k * head_dim)
    proj = d * d
    attn_per = qkv + proj
    ffn = int(config._ffn_parameter_count())
    router_per = 0
    routed_per = 0
    shared_per = 0
    if config.uses_moe:
        router_per = int(config.n_routed_experts) * d
        if getattr(config, "moe_router_bias", False):
            router_per += int(config.n_routed_experts)
        routed_per = int(config.n_routed_experts) * ffn
        shared_per = int(getattr(config, "n_shared_experts", 0) or 0) * ffn
    dense_ffn_per = 0 if config.uses_moe else ffn
    norm_total = norm_per + n_layers * 2 * norm_per
    attention_total = n_layers * attn_per
    moe_router_total = n_layers * router_per
    routed_experts_total = n_layers * routed_per
    shared_experts_total = n_layers * shared_per
    dense_ffn_total = n_layers * dense_ffn_per
    lm_head = 0 if config.tie_embeddings else v * d
    components = _empty_components()
    components["embeddings"] = int(embeddings)
    components["attention"] = int(attention_total)
    components["normalization"] = int(norm_total)
    components["moe_router"] = int(moe_router_total)
    components["routed_experts"] = int(routed_experts_total)
    components["shared_experts"] = int(shared_experts_total)
    components["lm_head"] = int(lm_head)
    components["dense_feed_forward"] = int(dense_ffn_total)
    total = int(sum(components.values()))
    active = int(config.active_parameter_count())
    return {
        "status": STATUS_CONFIGURED,
        "method": "AtomicModelConfig mathematical accounting",
        "config_hash": config.config_hash(),
        "total_parameters": total,
        "active_parameters_per_token": active,
        "trainable_parameters": total,
        "non_trainable_parameters": 0,
        "tied_embeddings": bool(config.tie_embeddings),
        "uses_moe": bool(config.uses_moe),
        "components": components,
        "moe": {
            "n_routed_experts": int(getattr(config, "n_routed_experts", 0) or 0),
            "n_shared_experts": int(getattr(config, "n_shared_experts", 0) or 0),
            "n_activated_experts": int(getattr(config, "n_activated_experts", 0) or 0),
            "active_parameters_exclude_unselected_routed_experts": bool(config.uses_moe),
        },
    }


def _torch_module_report(model: Any) -> dict[str, Any]:
    try:
        import torch  # noqa: F401
    except Exception as exc:
        raise RuntimeError(f"torch_required_for_instantiated_report:{exc}") from exc
    components = _empty_components()
    trainable = 0
    non_trainable = 0
    named = []
    seen = set()
    for name, param in model.named_parameters():
        n = int(param.numel())
        key = param.data_ptr()
        if key in seen:
            continue
        seen.add(key)
        named.append((name, n, bool(param.requires_grad), tuple(int(x) for x in param.shape)))
        bucket = _component_for_name(name)
        components[bucket] += n
        if param.requires_grad:
            trainable += n
        else:
            non_trainable += n
    total = int(sum(components.values()))
    config = getattr(model, "config", None)
    active = int(model.active_parameter_count()) if hasattr(model, "active_parameter_count") else None
    return {
        "status": STATUS_INSTANTIATED,
        "method": "sum(p.numel() for p in model.parameters()) with unique parameter identity",
        "config_hash": config.config_hash() if config is not None else None,
        "total_parameters": total,
        "active_parameters_per_token": active,
        "trainable_parameters": int(trainable),
        "non_trainable_parameters": int(non_trainable),
        "tied_embeddings": bool(getattr(config, "tie_embeddings", False)) if config is not None else None,
        "uses_moe": bool(getattr(config, "uses_moe", False)) if config is not None else None,
        "components": components,
        "parameter_tensors": [
            {"name": n, "numel": c, "trainable": t, "shape": list(s)} for n, c, t, s in named
        ],
    }


def count_model_parameters(model: Any) -> dict[str, Any]:
    """Return component and trainability counts for a real PyTorch model."""
    return _torch_module_report(model)


def instantiate_parameter_report(config: AtomicModelConfig, *, device: str = "cpu") -> dict[str, Any]:
    try:
        import torch
        from .torch_model import AtomicTorchDecoder
    except Exception as exc:
        return {
            "status": STATUS_UNVERIFIED,
            "method": "AtomicTorchDecoder instantiation",
            "error": str(exc),
        }
    config.validate()
    torch.manual_seed(int(config.seed))
    model = AtomicTorchDecoder(config)
    model.to(device)
    model.eval()
    report = _torch_module_report(model)
    report["device"] = str(device)
    return report


def _extract_checkpoint_model_state(payload: dict[str, Any]) -> dict[str, Any]:
    for key in ("model_state", "model_state_dict", "state_dict", "model"):
        value = payload.get(key)
        if isinstance(value, dict) and value and all(hasattr(v, "shape") or isinstance(v, (list, tuple)) for v in value.values()):
            # 'model' might be something else; accept tensor-like dicts
            if any(hasattr(v, "numel") for v in value.values()):
                return value
    # Some checkpoints store state directly
    if payload and all(isinstance(k, str) for k in payload.keys()) and any(hasattr(v, "numel") for v in payload.values()):
        # Heuristic: looks like a raw state dict
        if "config" not in payload and "format" not in payload:
            return payload
    raise ValueError("checkpoint_model_state_not_found")


def _extract_checkpoint_config(payload: dict[str, Any]) -> dict[str, Any] | None:
    for key in ("config", "model_config", "architecture_config"):
        value = payload.get(key)
        if isinstance(value, dict) and "d_model" in value and "n_layers" in value:
            return value
    state = payload.get("state")
    if isinstance(state, dict) and isinstance(state.get("config"), dict):
        return state["config"]
    return None


def inspect_checkpoint_parameters(path: str, *, expected_config: AtomicModelConfig | None = None) -> dict[str, Any]:
    try:
        import torch
    except Exception as exc:
        return {
            "status": STATUS_UNVERIFIED,
            "method": "torch.load checkpoint tensor accounting",
            "checkpoint_path": path,
            "error": str(exc),
        }
    if not os.path.exists(path):
        return {
            "status": STATUS_UNVERIFIED,
            "method": "torch.load checkpoint tensor accounting",
            "checkpoint_path": path,
            "error": "checkpoint_not_found",
        }
    try:
        payload = torch.load(path, map_location="cpu", weights_only=False)
    except Exception as exc:
        return {
            "status": STATUS_UNVERIFIED,
            "method": "torch.load checkpoint tensor accounting",
            "checkpoint_path": path,
            "error": f"checkpoint_load_failed:{exc}",
        }
    report: dict[str, Any] = {
        "status": STATUS_UNVERIFIED,
        "method": "torch.load checkpoint tensor accounting",
        "checkpoint_path": os.path.abspath(path),
        "checkpoint_sha256": _sha256_file(path),
        "checkpoint_format": payload.get("format") if isinstance(payload, dict) else None,
    }
    if not isinstance(payload, dict):
        report["error"] = "checkpoint_payload_not_dict"
        return report

    ck_config_dict = _extract_checkpoint_config(payload)
    report["checkpoint_config_hash"] = payload.get("config_hash")
    report["checkpoint_config_present"] = ck_config_dict is not None

    try:
        state = _extract_checkpoint_model_state(payload)
    except Exception as exc:
        report["error"] = str(exc)
        return report

    components = _empty_components()
    tensors = []
    total = 0
    for name, tensor in state.items():
        if not hasattr(tensor, "numel"):
            report.setdefault("errors", []).append(f"non_tensor_state_entry:{name}")
            continue
        n = int(tensor.numel())
        shape = [int(x) for x in tensor.shape]
        bucket = _component_for_name(name)
        components[bucket] += n
        total += n
        tensors.append({"name": name, "numel": n, "shape": shape, "dtype": str(getattr(tensor, "dtype", "unknown"))})
    report["total_parameters"] = int(total)
    report["components"] = components
    report["tensor_count"] = len(tensors)
    report["tensors"] = tensors

    errors: list[str] = list(report.get("errors", []))
    warnings: list[str] = []
    comparison: dict[str, Any] = {}

    cfg = expected_config
    if cfg is None and ck_config_dict is not None:
        try:
            cfg = AtomicModelConfig.from_dict(ck_config_dict)
        except Exception as exc:
            errors.append(f"checkpoint_config_invalid:{exc}")
    if cfg is not None:
        cfg.validate()
        comparison["config_hash"] = cfg.config_hash()
        comparison["expected_total_parameters"] = int(cfg.parameter_count())
        comparison["expected_active_parameters_per_token"] = int(cfg.active_parameter_count())
        comparison["total_matches_config"] = int(total) == int(cfg.parameter_count())
        if not comparison["total_matches_config"]:
            errors.append("checkpoint_total_does_not_match_config")
        if report.get("checkpoint_config_hash") and report["checkpoint_config_hash"] != cfg.config_hash():
            errors.append("checkpoint_config_hash_mismatch")
        # Build a reference model state dict on CPU/meta? We build small model on CPU for shape/key comparison.
        try:
            from .torch_model import AtomicTorchDecoder
            ref = AtomicTorchDecoder(cfg)
            ref_state = ref.state_dict()
            ref_keys = set(ref_state.keys())
            ck_keys = set(state.keys())
            missing = sorted(ref_keys - ck_keys)
            unexpected = sorted(ck_keys - ref_keys)
            shape_mismatches = []
            for k in sorted(ref_keys & ck_keys):
                rs = tuple(int(x) for x in ref_state[k].shape)
                cs = tuple(int(x) for x in state[k].shape)
                if rs != cs:
                    shape_mismatches.append({"name": k, "expected": list(rs), "actual": list(cs)})
            comparison["missing_keys"] = missing
            comparison["unexpected_keys"] = unexpected
            comparison["shape_mismatches"] = shape_mismatches
            if missing:
                errors.append("checkpoint_missing_keys")
            if unexpected:
                errors.append("checkpoint_unexpected_keys")
            if shape_mismatches:
                errors.append("checkpoint_shape_mismatches")
            report["status"] = STATUS_CHECKPOINT_VERIFIED if not errors else STATUS_UNVERIFIED
            report["active_parameters_per_token"] = int(cfg.active_parameter_count())
            report["trainable_parameters"] = int(total)
            report["non_trainable_parameters"] = 0
            report["tied_embeddings"] = bool(cfg.tie_embeddings)
            report["uses_moe"] = bool(cfg.uses_moe)
        except Exception as exc:
            errors.append(f"checkpoint_reference_instantiation_failed:{exc}")
            report["status"] = STATUS_UNVERIFIED
    else:
        warnings.append("no_reference_config_available; checkpoint totals are unverified against architecture")
        report["status"] = STATUS_UNVERIFIED

    report["comparison"] = comparison
    report["errors"] = errors
    report["warnings"] = warnings
    return report


def cross_verify_parameter_sources(
    config: AtomicModelConfig,
    *,
    instantiated: dict[str, Any] | None = None,
    checkpoint: dict[str, Any] | None = None,
) -> dict[str, Any]:
    config.validate()
    configured = config_parameter_breakdown(config)
    sources: dict[str, Any] = {"configured": configured}
    if instantiated is not None:
        sources["instantiated"] = instantiated
    if checkpoint is not None:
        sources["checkpoint"] = checkpoint

    errors: list[str] = []
    warnings: list[str] = []
    comparisons: dict[str, Any] = {}

    cfg_total = int(configured["total_parameters"])
    cfg_active = int(configured["active_parameters_per_token"])
    cfg_hash = configured["config_hash"]

    if instantiated is not None and instantiated.get("status") != STATUS_UNVERIFIED:
        inst_total = instantiated.get("total_parameters")
        inst_active = instantiated.get("active_parameters_per_token")
        comparisons["config_vs_instantiated"] = {
            "config_total": cfg_total,
            "instantiated_total": inst_total,
            "total_match": inst_total == cfg_total,
            "config_active": cfg_active,
            "instantiated_active": inst_active,
            "active_match": inst_active == cfg_active,
            "config_hash_match": instantiated.get("config_hash") == cfg_hash,
        }
        if inst_total != cfg_total:
            errors.append("config_vs_instantiated_total_mismatch")
        if inst_active != cfg_active:
            errors.append("config_vs_instantiated_active_mismatch")
        if instantiated.get("config_hash") != cfg_hash:
            errors.append("config_vs_instantiated_config_hash_mismatch")
    elif instantiated is not None:
        warnings.append("instantiated_source_unverified")
        if instantiated.get("error"):
            errors.append(f"instantiated_error:{instantiated['error']}")

    if checkpoint is not None:
        ck_total = checkpoint.get("total_parameters")
        comparisons["config_vs_checkpoint"] = {
            "config_total": cfg_total,
            "checkpoint_total": ck_total,
            "total_match": ck_total == cfg_total,
            "config_hash": cfg_hash,
            "checkpoint_config_hash": checkpoint.get("checkpoint_config_hash") or checkpoint.get("comparison", {}).get("config_hash"),
            "missing_keys": checkpoint.get("comparison", {}).get("missing_keys", []),
            "unexpected_keys": checkpoint.get("comparison", {}).get("unexpected_keys", []),
            "shape_mismatches": checkpoint.get("comparison", {}).get("shape_mismatches", []),
            "status": checkpoint.get("status"),
        }
        if checkpoint.get("status") != STATUS_CHECKPOINT_VERIFIED:
            errors.append("checkpoint_not_verified")
        if ck_total != cfg_total:
            errors.append("config_vs_checkpoint_total_mismatch")
        for e in checkpoint.get("errors", []) or []:
            errors.append(f"checkpoint:{e}")

    # Determine overall status conservatively
    if checkpoint is not None:
        overall = STATUS_CHECKPOINT_VERIFIED if checkpoint.get("status") == STATUS_CHECKPOINT_VERIFIED and not any(e.startswith("config_vs_checkpoint") or e.startswith("config_vs_instantiated") for e in errors) else STATUS_UNVERIFIED
    elif instantiated is not None and instantiated.get("status") == STATUS_INSTANTIATED and not errors:
        overall = STATUS_INSTANTIATED
    elif not errors:
        overall = STATUS_CONFIGURED
    else:
        overall = STATUS_UNVERIFIED

    return {
        "overall_status": overall,
        "config_hash": cfg_hash,
        "total_parameters": cfg_total,
        "active_parameters_per_token": cfg_active,
        "sources": sources,
        "comparisons": comparisons,
        "errors": errors,
        "warnings": warnings,
    }


def build_parameter_report(
    *,
    profile: str,
    config: AtomicModelConfig,
    checkpoint_path: str | None = None,
    instantiate: bool = False,
    device: str = "cpu",
) -> dict[str, Any]:
    config.validate()
    instantiated = instantiate_parameter_report(config, device=device) if instantiate else None
    checkpoint = inspect_checkpoint_parameters(checkpoint_path, expected_config=config) if checkpoint_path else None
    verification = cross_verify_parameter_sources(config, instantiated=instantiated, checkpoint=checkpoint)

    configured = verification["sources"]["configured"]
    component_breakdown = configured["components"]
    if instantiated and instantiated.get("status") != STATUS_UNVERIFIED:
        component_breakdown = instantiated.get("components", component_breakdown)
    if checkpoint and checkpoint.get("status") == STATUS_CHECKPOINT_VERIFIED:
        component_breakdown = checkpoint.get("components", component_breakdown)

    try:
        import torch
        torch_version = torch.__version__
    except Exception:
        torch_version = None

    report = {
        "format": REPORT_FORMAT,
        "model_id": MODEL_ID,
        "profile": profile,
        "config_hash": config.config_hash(),
        "checkpoint_path": os.path.abspath(checkpoint_path) if checkpoint_path else None,
        "checkpoint_hash": _sha256_file(checkpoint_path) if checkpoint_path else None,
        "status": verification["overall_status"],
        "verification_status": verification["overall_status"],
        "verification_statuses": {
            "configured": STATUS_CONFIGURED,
            "instantiated": instantiated.get("status") if instantiated else "NOT_REQUESTED",
            "checkpoint": checkpoint.get("status") if checkpoint else "NOT_REQUESTED",
            "overall": verification["overall_status"],
        },
        "total_parameters": int(config.parameter_count()),
        "active_parameters_per_token": int(config.active_parameter_count()),
        "trainable_parameters": int(config.parameter_count()),
        "non_trainable_parameters": 0,
        "tied_embeddings": bool(config.tie_embeddings),
        "component_breakdown": component_breakdown,
        "moe": {
            "uses_moe": bool(config.uses_moe),
            "n_routed_experts": int(getattr(config, "n_routed_experts", 0) or 0),
            "n_shared_experts": int(getattr(config, "n_shared_experts", 0) or 0),
            "n_activated_experts": int(getattr(config, "n_activated_experts", 0) or 0),
        },
        "sources": verification["sources"],
        "comparisons": verification["comparisons"],
        "errors": verification["errors"],
        "warnings": verification["warnings"],
        "generated_at": _now_utc(),
        "torch_version": torch_version,
    }
    report["report_sha256"] = sha256_text(stable_json({k: v for k, v in report.items() if k != "report_sha256"}))
    return report


def write_parameter_report(path: str, report: dict[str, Any]) -> str:
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, sort_keys=True, ensure_ascii=False)
        f.write("\n")
    return os.path.abspath(path)


def _load_config_from_path(path: str) -> AtomicModelConfig:
    with open(path, "r", encoding="utf-8") as f:
        obj = json.load(f)
    if isinstance(obj, dict) and "config" in obj and isinstance(obj["config"], dict):
        obj = obj["config"]
    if isinstance(obj, dict) and "architecture" in obj and isinstance(obj["architecture"], dict) and "config" in obj["architecture"]:
        obj = obj["architecture"]["config"]
    return AtomicModelConfig.from_dict(obj)


def build_profile_parameter_report(
    profile: str,
    *,
    checkpoint_path: str | None = None,
    instantiate: bool = False,
    device: str = "cpu",
) -> dict[str, Any]:
    from .scaling import get_preset
    preset = get_preset(profile)
    report = build_parameter_report(
        profile=profile,
        config=preset.config,
        checkpoint_path=checkpoint_path,
        instantiate=instantiate,
        device=device,
    )
    report["preset_target_parameters"] = int(preset.target_parameters)
    report["realized_parameters_configured"] = int(preset.realized_parameters)
    report["profile_locked"] = bool(preset.locked)
    report["profile_notes"] = list(preset.notes)
    report["report_sha256"] = sha256_text(stable_json({k: v for k, v in report.items() if k != "report_sha256"}))
    return report


def main(argv: list[str] | None = None) -> int:
    import argparse
    parser = argparse.ArgumentParser(description="AXYRON parameter intelligence report")
    parser.add_argument("--profile", help="scaling profile name")
    parser.add_argument("--config", help="path to config JSON")
    parser.add_argument("--checkpoint", help="checkpoint path to audit")
    parser.add_argument("--instantiate", action="store_true", help="instantiate real PyTorch model")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--output", help="write JSON report to path")
    parser.add_argument("--all-profiles", action="store_true", help="report all scaling profiles (CONFIGURED only unless --instantiate)")
    args = parser.parse_args(argv)

    if args.all_profiles:
        from .scaling import SCALE_ORDER
        reports = [build_profile_parameter_report(p, instantiate=args.instantiate, device=args.device, checkpoint_path=args.checkpoint if args.profile == p else None) for p in SCALE_ORDER]
        payload = {"format": REPORT_FORMAT, "model_id": MODEL_ID, "generated_at": _now_utc(), "profiles": reports}
        payload["report_sha256"] = sha256_text(stable_json({k: v for k, v in payload.items() if k != "report_sha256"}))
    elif args.profile:
        payload = build_profile_parameter_report(args.profile, checkpoint_path=args.checkpoint, instantiate=args.instantiate, device=args.device)
    elif args.config:
        cfg = _load_config_from_path(args.config)
        payload = build_parameter_report(profile=args.profile or "config", config=cfg, checkpoint_path=args.checkpoint, instantiate=args.instantiate, device=args.device)
    else:
        raise SystemExit("provide --profile, --config, or --all-profiles")

    text = json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False)
    if args.output:
        write_parameter_report(args.output, payload)
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
