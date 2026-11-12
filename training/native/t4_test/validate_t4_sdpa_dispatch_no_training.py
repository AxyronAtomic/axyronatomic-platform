#!/usr/bin/env python3
"""Profile actual PyTorch SDPA dispatch for AtomicTorchDecoder without updating weights."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import torch
from torch.profiler import ProfilerActivity, profile

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder


def classify(events: list[str]) -> tuple[str, list[str]]:
    matches = []
    rules = (
        ("flash", ("_scaled_dot_product_flash_attention", "flash_attention")),
        ("efficient", ("_scaled_dot_product_efficient_attention", "efficient_attention")),
        ("cudnn", ("_scaled_dot_product_cudnn_attention", "cudnn_attention")),
        ("math", ("_scaled_dot_product_attention_math", "scaled_dot_product_attention")),
    )
    for label, needles in rules:
        found = [name for name in events if any(needle in name.lower() for needle in needles)]
        if found:
            matches.append((label, found))
    if not matches:
        return "unknown", []
    # Prefer the concrete backend operator; generic wrapper events are fallback only.
    for preferred in ("flash", "efficient", "cudnn", "math"):
        for label, names in matches:
            if label == preferred:
                concrete = [n for n in names if n.split("::")[-1].startswith("_scaled_dot_product_")]
                return label, sorted(set(concrete or names))
    return "unknown", []


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--require-t4", action="store_true")
    parser.add_argument("--batch-size", type=int, default=2)
    parser.add_argument("--sequence-length", type=int, default=64)
    parser.add_argument("--context-length", type=int, default=128)
    parser.add_argument("--layers", type=int, default=2)
    parser.add_argument("--width", type=int, default=128)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--ff-width", type=int, default=512)
    parser.add_argument("--vocab-size", type=int, default=512)
    parser.add_argument("--seed", type=int, default=20261112)
    args = parser.parse_args()

    report = {
        "ok": False,
        "mode": "synthetic_native_model_sdpa_dispatch_profile_no_training",
        "training_started": False,
        "optimizer_created": False,
        "optimizer_step_called": False,
        "checkpoint_written": False,
        "weights_modified": False,
        "device": None,
        "gpu_name": None,
        "gpu_capability": None,
        "precision": "autocast_fp16",
        "attention_backend_requested": "sdpa",
        "attention_backend_selected": "sdpa",
        "attention_kernel_effective": "unknown",
        "attention_kernel_effective_verified": False,
        "attention_operator_events": [],
        "model_parameters": None,
        "loss_finite": False,
        "gradients_finite": False,
        "weights_unchanged": False,
        "peak_allocated_gib": None,
        "peak_reserved_gib": None,
        "errors": [],
    }

    try:
        if not torch.cuda.is_available():
            raise RuntimeError("cuda_unavailable")
        if args.batch_size < 1 or args.sequence_length < 2 or args.sequence_length > args.context_length:
            raise ValueError("invalid_batch_or_sequence_length")

        device = torch.device("cuda")
        props = torch.cuda.get_device_properties(device)
        capability = torch.cuda.get_device_capability(device)
        report.update({
            "device": str(device),
            "gpu_name": props.name,
            "gpu_capability": list(capability),
            "gpu_total_memory_gib": round(props.total_memory / (1024 ** 3), 4),
            "torch_version": torch.__version__,
            "cuda_runtime_version": torch.version.cuda,
        })
        if args.require_t4 and ("T4" not in props.name or capability != (7, 5)):
            raise RuntimeError(f"expected_nvidia_t4_compute_75_got:{props.name}:{capability}")

        torch.manual_seed(args.seed)
        torch.cuda.manual_seed_all(args.seed)
        config = AtomicModelConfig(
            vocab_size=args.vocab_size,
            context_length=args.context_length,
            n_layers=args.layers,
            d_model=args.width,
            n_heads=args.heads,
            d_ff=args.ff_width,
            dropout=0.0,
            seed=args.seed,
            init="random",
        )
        config.validate()
        model = AtomicTorchDecoder(config, attention_backend="sdpa").to(device)
        model.train()
        before = [p.detach().cpu().clone() for p in model.parameters()]
        input_ids = torch.randint(0, args.vocab_size, (args.batch_size, args.sequence_length),
                                  device=device, dtype=torch.long)
        targets = torch.roll(input_ids, shifts=-1, dims=1)
        model.zero_grad(set_to_none=True)
        torch.cuda.reset_peak_memory_stats(device)

        with profile(activities=[ProfilerActivity.CPU, ProfilerActivity.CUDA],
                     record_shapes=False, profile_memory=False) as prof:
            with torch.autocast(device_type="cuda", dtype=torch.float16):
                logits, loss = model(input_ids, targets)
            if loss is None or not bool(torch.isfinite(loss).item()):
                raise RuntimeError("loss_not_finite")
            loss.backward()
            torch.cuda.synchronize(device)

        event_names = [event.key for event in prof.key_averages()]
        kernel, operator_events = classify(event_names)
        grads = [p.grad for p in model.parameters()]
        gradients_finite = bool(grads) and all(
            g is not None and bool(torch.isfinite(g).all().item()) for g in grads
        )
        unchanged = all(torch.equal(old, current.detach().cpu())
                        for old, current in zip(before, model.parameters()))
        if not gradients_finite:
            raise RuntimeError("gradient_validation_failed")
        if not unchanged:
            raise RuntimeError("model_parameters_changed_without_optimizer")

        report.update({
            "ok": True,
            "attention_kernel_effective": kernel,
            "attention_kernel_effective_verified": kernel != "unknown",
            "attention_operator_events": operator_events,
            "model_parameters": model.parameter_count(),
            "logits_shape": list(logits.shape),
            "loss_finite": True,
            "gradients_finite": gradients_finite,
            "weights_unchanged": unchanged,
            "peak_allocated_gib": round(torch.cuda.max_memory_allocated(device) / (1024 ** 3), 6),
            "peak_reserved_gib": round(torch.cuda.max_memory_reserved(device) / (1024 ** 3), 6),
        })
    except Exception as exc:
        report["errors"].append(f"{type(exc).__name__}:{exc}")
    finally:
        report["training_started"] = False
        report["optimizer_created"] = False
        report["optimizer_step_called"] = False
        report["checkpoint_written"] = False
        report["weights_modified"] = False
        print(json.dumps(report, ensure_ascii=False, sort_keys=True))

    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
