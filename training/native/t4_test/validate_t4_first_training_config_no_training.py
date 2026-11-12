#!/usr/bin/env python3
"""Validate the exact first-training V1 T4 model config without performing an update.

This builds the configured native MoE decoder, runs one synthetic FP16
forward/backward pass, checks finite loss/gradients and unchanged parameters.
It creates no optimizer, performs no optimizer step, writes no checkpoint,
does not read the corpus, and never starts a training loop.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--config",
        type=Path,
        default=ROOT / "configs" / "training_axyron_first_training_v1_t4.json",
    )
    args = parser.parse_args()
    config_path = args.config.resolve()

    report = {
        "ok": False,
        "mode": "exact_first_training_config_forward_backward_no_training",
        "training_started": False,
        "optimizer_created": False,
        "optimizer_step_called": False,
        "checkpoint_written": False,
        "weights_modified": False,
        "corpus_read": False,
        "precision": "fp16",
        "device": None,
        "gpu_name": None,
        "gpu_capability": None,
        "gpu_total_memory_gib": None,
        "config_sha256": None,
        "model_parameters": None,
        "active_parameters_per_token": None,
        "logits_shape": None,
        "loss_finite": False,
        "gradient_parameter_count": 0,
        "missing_gradient_parameter_count": None,
        "gradients_finite": False,
        "router_gradient_present": False,
        "weights_unchanged": False,
        "peak_allocated_gib": None,
        "peak_reserved_gib": None,
        "errors": [],
    }

    try:
        with config_path.open("r", encoding="utf-8") as handle:
            run_config = json.load(handle)

        policy = run_config.get("execution_authorization", {})
        gates = run_config.get("gates", {})
        training = run_config.get("training", {})
        if policy.get("authorized") is not False:
            raise RuntimeError("training_authorization_must_remain_disabled")
        if training.get("budget_approved") is not False:
            raise RuntimeError("paid_compute_budget_must_remain_unapproved")
        if gates.get("no_paid_gpu") is not True:
            raise RuntimeError("no_paid_gpu_gate_must_remain_enabled")
        if gates.get("no_production_training") is not True:
            raise RuntimeError("no_production_training_gate_must_remain_enabled")
        if gates.get("no_deploy") is not True:
            raise RuntimeError("no_deploy_gate_must_remain_enabled")
        if gates.get("no_weight_publication") is not True:
            raise RuntimeError("no_weight_publication_gate_must_remain_enabled")
        if run_config.get("data", {}).get("is_production_corpus") is not False:
            raise RuntimeError("validator_only_accepts_synthetic_nonproduction_config")
        if training.get("precision") != "fp16":
            raise RuntimeError("first_training_t4_precision_must_be_fp16")

        if not torch.cuda.is_available():
            raise RuntimeError("cuda_unavailable")
        device = torch.device("cuda")
        props = torch.cuda.get_device_properties(device)
        capability = torch.cuda.get_device_capability(device)
        if "T4" not in props.name or capability != (7, 5):
            raise RuntimeError(
                f"expected_nvidia_t4_compute_75_got:{props.name}:{capability}"
            )

        model_config = AtomicModelConfig(**run_config["architecture"]["config"])
        model_config.validate()
        if not model_config.uses_moe:
            raise RuntimeError("expected_moe_architecture_in_first_training_config")

        report.update({
            "device": str(device),
            "gpu_name": props.name,
            "gpu_capability": list(capability),
            "gpu_total_memory_gib": round(props.total_memory / (1024 ** 3), 4),
            "config_sha256": sha256_file(config_path),
        })

        seed = int(model_config.seed)
        torch.manual_seed(seed)
        torch.cuda.manual_seed_all(seed)
        model = AtomicTorchDecoder(model_config, attention_backend="sdpa").to(device)
        model.train()

        before = [
            parameter.detach().cpu().clone()
            for parameter in model.parameters()
        ]
        batch_size = int(training["batch_size"])
        sequence_length = int(model_config.context_length)
        input_ids = torch.randint(
            0,
            model_config.vocab_size,
            (batch_size, sequence_length),
            device=device,
            dtype=torch.long,
        )
        targets = torch.roll(input_ids, shifts=-1, dims=1)

        torch.cuda.reset_peak_memory_stats(device)
        model.zero_grad(set_to_none=True)
        with torch.autocast(device_type="cuda", dtype=torch.float16):
            logits, loss = model(input_ids, targets)
            auxiliary = getattr(model, "last_aux_loss", None)
            if auxiliary is not None:
                loss = loss + auxiliary

        torch.cuda.synchronize(device)
        expected_shape = (
            batch_size,
            sequence_length,
            model_config.vocab_size,
        )
        if tuple(logits.shape) != expected_shape:
            raise RuntimeError(
                f"unexpected_logits_shape:{tuple(logits.shape)}:expected:{expected_shape}"
            )
        if loss is None or not bool(torch.isfinite(loss).item()):
            raise RuntimeError("loss_not_finite")

        loss.backward()
        torch.cuda.synchronize(device)

        gradients = [
            (name, parameter.grad)
            for name, parameter in model.named_parameters()
        ]
        present = [(name, grad) for name, grad in gradients if grad is not None]
        missing = len(gradients) - len(present)
        finite = all(bool(torch.isfinite(grad).all().item()) for _, grad in present)
        router_gradient = any(
            "router" in name.lower() and grad is not None
            for name, grad in gradients
        )
        if not present or not finite:
            raise RuntimeError(
                f"gradient_validation_failed:present={len(present)}:"
                f"missing={missing}:finite={finite}"
            )
        if not router_gradient:
            raise RuntimeError("moe_router_gradient_missing")

        unchanged = all(
            torch.equal(old, current.detach().cpu())
            for old, current in zip(before, model.parameters())
        )
        if not unchanged:
            raise RuntimeError("model_parameters_changed_without_optimizer")

        report.update({
            "ok": True,
            "model_parameters": model.parameter_count(),
            "active_parameters_per_token": model.active_parameter_count(),
            "logits_shape": list(logits.shape),
            "loss_finite": True,
            "gradient_parameter_count": len(present),
            "missing_gradient_parameter_count": missing,
            "gradients_finite": True,
            "router_gradient_present": True,
            "weights_unchanged": True,
            "peak_allocated_gib": round(
                torch.cuda.max_memory_allocated(device) / (1024 ** 3), 6
            ),
            "peak_reserved_gib": round(
                torch.cuda.max_memory_reserved(device) / (1024 ** 3), 6
            ),
            "attention_backend_requested": model.attention_backend_requested,
            "attention_backend_selected": model.attention_backend_selected,
            "attention_backend_effective": model.attention_backend_effective,
            "attention_backend_effective_verified": (
                model.attention_backend_effective_verified
            ),
        })
    except Exception as exc:
        report["errors"].append(f"{type(exc).__name__}:{exc}")
    finally:
        report["training_started"] = False
        report["optimizer_created"] = False
        report["optimizer_step_called"] = False
        report["checkpoint_written"] = False
        report["weights_modified"] = False
        report["corpus_read"] = False
        print(json.dumps(report, ensure_ascii=False, sort_keys=True))

    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
