#!/usr/bin/env python3
"""No-update CUDA validation for the current native AtomicTorchDecoder.

Runs one synthetic forward/backward pass only. It does not create an optimizer,
step weights, train, write checkpoints, or save artifacts.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder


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
        "mode": "synthetic_native_model_forward_backward_no_training",
        "training_started": False,
        "optimizer_created": False,
        "optimizer_step_called": False,
        "checkpoint_written": False,
        "weights_modified": False,
        "precision": "autocast_fp16",
        "device": None,
        "gpu_name": None,
        "gpu_capability": None,
        "model_parameters": None,
        "logits_shape": None,
        "loss_finite": False,
        "gradients_present": False,
        "gradients_finite": False,
        "gradient_parameter_count": 0,
        "missing_gradient_parameter_count": None,
        "weights_unchanged": False,
        "peak_allocated_gib": None,
        "peak_reserved_gib": None,
        "attention_backend_effective_verified": False,
        "errors": [],
    }

    try:
        if not torch.cuda.is_available():
            raise RuntimeError("cuda_unavailable")
        if args.batch_size < 1 or args.sequence_length < 2:
            raise ValueError("invalid_batch_or_sequence_length")
        if args.sequence_length > args.context_length:
            raise ValueError("sequence_exceeds_context_length")

        device = torch.device("cuda")
        props = torch.cuda.get_device_properties(device)
        capability = torch.cuda.get_device_capability(device)
        gpu_name = props.name
        report.update({
            "device": str(device),
            "gpu_name": gpu_name,
            "gpu_capability": list(capability),
            "gpu_total_memory_gib": round(props.total_memory / (1024 ** 3), 4),
        })
        if args.require_t4 and ("T4" not in gpu_name or capability != (7, 5)):
            raise RuntimeError(f"expected_nvidia_t4_compute_75_got:{gpu_name}:{capability}")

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

        # CPU copies allow an exact post-backward check that no parameter was updated.
        before = [parameter.detach().cpu().clone() for parameter in model.parameters()]
        input_ids = torch.randint(
            0, args.vocab_size, (args.batch_size, args.sequence_length),
            device=device, dtype=torch.long,
        )
        targets = torch.roll(input_ids, shifts=-1, dims=1)

        torch.cuda.reset_peak_memory_stats(device)
        model.zero_grad(set_to_none=True)
        with torch.autocast(device_type="cuda", dtype=torch.float16):
            logits, loss = model(input_ids, targets)

        torch.cuda.synchronize(device)
        if logits.shape != (args.batch_size, args.sequence_length, args.vocab_size):
            raise RuntimeError(f"unexpected_logits_shape:{tuple(logits.shape)}")
        if loss is None or not bool(torch.isfinite(loss).item()):
            raise RuntimeError("loss_not_finite")

        loss.backward()
        torch.cuda.synchronize(device)

        grads = [p.grad for p in model.parameters()]
        missing = sum(grad is None for grad in grads)
        present = [grad for grad in grads if grad is not None]
        finite = all(bool(torch.isfinite(grad).all().item()) for grad in present)
        if not present or missing or not finite:
            raise RuntimeError(
                f"gradient_validation_failed:present={len(present)}:missing={missing}:finite={finite}"
            )

        unchanged = all(
            torch.equal(old, current.detach().cpu())
            for old, current in zip(before, model.parameters())
        )
        if not unchanged:
            raise RuntimeError("model_parameters_changed_without_optimizer")

        report.update({
            "ok": True,
            "model_parameters": model.parameter_count(),
            "logits_shape": list(logits.shape),
            "loss_finite": True,
            "gradients_present": True,
            "gradients_finite": True,
            "gradient_parameter_count": len(present),
            "missing_gradient_parameter_count": missing,
            "weights_unchanged": True,
            "peak_allocated_gib": round(torch.cuda.max_memory_allocated(device) / (1024 ** 3), 6),
            "peak_reserved_gib": round(torch.cuda.max_memory_reserved(device) / (1024 ** 3), 6),
            "attention_backend_requested": model.attention_backend_requested,
            "attention_backend_selected": model.attention_backend_selected,
            "attention_backend_effective": model.attention_backend_effective,
            "attention_backend_effective_verified": model.attention_backend_effective_verified,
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
