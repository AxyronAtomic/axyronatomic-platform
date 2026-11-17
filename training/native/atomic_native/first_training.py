"""Legacy fixture-validation runner for AXYRON FIRST TRAINING V1.

This module accepts only the small synthetic repository fixture and is NOT the
production corpus trainer. It must not be used for the first real training run.
For real, source-approved data use ``atomic_native.train_cli`` after the
GPU.ai hardware, corpus, tokenizer, and owner-authorization gates pass.
No provider resources are provisioned here.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path

from .compact_manifest import (
    ingest_jsonl_compact,
    iter_compact_split,
    load_compact_manifest,
    verify_compact_manifest,
)
from .config import AtomicModelConfig, MODEL_NAME, sha256_text
from .corpus import normalize_text, validate_corpus_metadata
from .tokenizer import ByteBPETokenizer


ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CONFIG = ROOT / "configs" / "training_axyron_first_training_v1.json"
DEFAULT_OUTPUT = ROOT / "runs" / "axyron_first_training_v1"


def _read_json(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as handle:
        value = json.load(handle)
    if not isinstance(value, dict):
        raise ValueError("training_config_must_be_json_object")
    return value


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _write_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2, sort_keys=True, default=str)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def _resolve(root: Path, value: str) -> Path:
    candidate = Path(value)
    return candidate if candidate.is_absolute() else root / candidate


def _validate_config(config: dict) -> None:
    if config.get("official_name") != MODEL_NAME:
        raise ValueError("official_model_name_mismatch")
    if config.get("classification") != "EXPERIMENTAL_FIRST_TRAINING_FROM_SCRATCH":
        raise ValueError("first_training_classification_mismatch")
    if config.get("data", {}).get("is_production_corpus") is not False:
        raise ValueError("first_training_runner_accepts_only_non_production_fixture")
    if config.get("training", {}).get("from_scratch_random_init") is not True:
        raise ValueError("first_training_must_use_random_initialization")
    if config.get("tokenizer", {}).get("train_split_only") is not True:
        raise ValueError("tokenizer_must_be_learned_from_train_split_only")
    gates = config.get("gates", {})
    if gates.get("no_paid_gpu") is not True or gates.get("no_weight_publication") is not True:
        raise ValueError("first_training_safety_gates_must_remain_enabled")
    execution_policy = config.get("execution_authorization")
    if not isinstance(execution_policy, dict) or not isinstance(execution_policy.get("authorized"), bool):
        raise ValueError("first_training_execution_authorization_policy_required")
    authorization_reference = execution_policy.get("authorization_reference")
    if authorization_reference is not None and not isinstance(authorization_reference, str):
        raise ValueError("first_training_authorization_reference_must_be_string_or_null")
    if execution_policy["authorized"] and not (
        isinstance(authorization_reference, str) and authorization_reference.strip()
    ):
        raise ValueError("first_training_authorized_window_requires_reference")
    ratios = config.get("data", {}).get("split_ratios")
    if not isinstance(ratios, list) or len(ratios) != 3:
        raise ValueError("three_data_split_ratios_required")
    if any(not isinstance(value, (int, float)) or value < 0 for value in ratios):
        raise ValueError("invalid_data_split_ratios")
    if abs(sum(ratios) - 1.0) > 1e-8 or ratios[0] <= 0 or ratios[1] <= 0 or ratios[2] <= 0:
        raise ValueError("train_validation_and_test_splits_must_be_non_empty")


def _token_count(manifest_path: Path, tokenizer: ByteBPETokenizer, split: str) -> tuple[int, int]:
    total = 0
    documents = 0
    separator_tokens = len(tokenizer.encode("\n\n"))
    for row in iter_compact_split(str(manifest_path), split):
        if documents:
            total += separator_tokens
        total += len(tokenizer.encode(row["text"]))
        documents += 1
    return total, documents



def _preflight(config: dict, config_path: Path, corpus_path: Path,
               output_dir: Path, device: str) -> dict:
    """Read-only validation of the fixture, environment and output destination."""
    if device not in ("cpu", "cuda"):
        raise ValueError("device_must_be_cpu_or_cuda")

    required = ("id", "text", "source", "license", "provenance", "authorization")
    seen_ids = set()
    seen_text_hashes = set()
    record_count = 0
    authorization_basis = config.get("data", {}).get("authorization_basis")
    authorization_basis_present = (
        isinstance(authorization_basis, str) and bool(authorization_basis.strip())
    )
    if not authorization_basis_present:
        raise ValueError("corpus_authorization_basis_missing")
    authorization_claims_match = True
    digest = hashlib.sha256()
    with corpus_path.open("rb") as handle:
        for line_number, raw in enumerate(handle, start=1):
            digest.update(raw)
            if not raw.strip():
                continue
            try:
                row = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError(f"invalid_corpus_jsonl_line:{line_number}") from exc
            if not isinstance(row, dict):
                raise ValueError(f"corpus_record_must_be_object:{line_number}")
            missing = [field for field in required
                       if not isinstance(row.get(field), str) or not row[field].strip()]
            if missing:
                raise ValueError(
                    f"corpus_record_missing_required_fields:{line_number}:{','.join(missing)}"
                )
            validate_corpus_metadata(row)
            if row["id"] in seen_ids:
                raise ValueError(f"duplicate_corpus_document_id:{row['id']}")
            seen_ids.add(row["id"])
            text_hash = sha256_text(normalize_text(row["text"]))
            if text_hash in seen_text_hashes:
                raise ValueError(f"duplicate_corpus_document_text:{text_hash}")
            seen_text_hashes.add(text_hash)
            if not authorization_basis_present or row["authorization"] != authorization_basis:
                authorization_claims_match = False
                if authorization_basis_present:
                    raise ValueError(f"corpus_authorization_basis_mismatch:{line_number}")
            record_count += 1

    if record_count < 3:
        raise ValueError("first_training_fixture_requires_at_least_three_records")

    torch_available = False
    torch_version = None
    pytorch_error = None
    device_status = "unavailable"
    try:
        torch_available = importlib.util.find_spec("torch") is not None
    except (ImportError, ModuleNotFoundError, ValueError):
        torch_available = False

    if not torch_available:
        pytorch_error = "pytorch_not_installed"
    else:
        try:
            import torch
            torch_version = str(torch.__version__)
            if device == "cuda":
                if torch.cuda.is_available():
                    device_status = "cuda_available"
                else:
                    pytorch_error = "cuda_requested_but_unavailable"
            else:
                # Exercise a tiny CPU operation so a discoverable but broken
                # PyTorch installation cannot pass the runtime preflight.
                probe = torch.ones((2, 2), dtype=torch.float32, device="cpu")
                result = probe @ probe
                expected = torch.full((2, 2), 2.0, dtype=torch.float32, device="cpu")
                if not torch.equal(result, expected):
                    raise RuntimeError("cpu_tensor_probe_mismatch")
                device_status = "cpu_runtime_verified"
        except Exception as exc:
            pytorch_error = f"pytorch_runtime_unavailable:{type(exc).__name__}"


    output_status = "ready"
    if output_dir.exists():
        if not output_dir.is_dir():
            raise ValueError("training_output_path_exists_and_is_not_directory")
        if any(output_dir.iterdir()):
            output_status = "non_empty_refused_by_execute_mode"
    elif not output_dir.parent.exists():
        output_status = "parent_directory_will_be_created_on_execute"

    preflight_ok = pytorch_error is None
    return {
        "status": (
            "PREFLIGHT_PASSED_NO_FILES_WRITTEN_NO_TRAINING_STARTED"
            if preflight_ok else
            "PREFLIGHT_BLOCKED_PYTORCH_OR_DEVICE_UNAVAILABLE"
        ),
        "model": config["official_name"],
        "device": device,
        "device_status": device_status,
        "pytorch_installed": torch_available,
        "pytorch_version": torch_version,
        "pytorch_error": pytorch_error,
        "corpus": {
            "path": str(corpus_path),
            "records": record_count,
            "sha256": digest.hexdigest(),
            "authorization_basis": authorization_basis,
            "authorization_basis_present": authorization_basis_present,
            "authorization_claims_match": authorization_claims_match,
            "authorization_verified": False,
            "authorization_verification_scope": (
                "self_declared_fixture_metadata_only_no_external_rights_check"
            ),
            "production_corpus": False,
        },
        "output": {"path": str(output_dir), "status": output_status},
        "safety": {
            "read_only": True,
            "training_started": False,
            "paid_compute_requested": False,
            "deployment_performed": False,
            "weights_published": False,
            "training_execution_authorized": (
                config.get("execution_authorization", {}).get("authorized") is True
            ),
        },
        "next_step": (
            "Install training/native/requirements-optional.txt in an isolated Python environment, then rerun --preflight."
            if not preflight_ok else
            "Preflight is read-only. Keep training disabled; a separate owner-approved training window is required before any execution."
        ),
    }


def _plan(config: dict, config_path: Path, corpus_path: Path, output_dir: Path,
          device: str) -> dict:
    architecture = config["architecture"]["config"]
    training = config["training"]
    return {
        "status": "DRY_RUN_NO_TRAINING_STARTED",
        "model": config["official_name"],
        "classification": config["classification"],
        "initialization": "random_from_scratch",
        "architecture": {
            "layers": architecture["n_layers"],
            "width": architecture["d_model"],
            "routed_experts": architecture["n_routed_experts"],
            "shared_experts": architecture["n_shared_experts"],
            "activated_experts": architecture["n_activated_experts"],
            "requested_vocab_size": config["tokenizer"]["vocab_size"],
            "context_length": architecture["context_length"],
        },
        "training": {
            "steps": training["steps"],
            "batch_size": training["batch_size"],
            "gradient_accumulation": training["grad_accum_steps"],
            "learning_rate": training["learning_rate"],
            "precision": training["precision"],
            "device": device,
            "streaming": training["streaming"],
        },
        "data": {
            "source": str(corpus_path),
            "split_ratios": config["data"]["split_ratios"],
            "production_corpus": False,
            "test_split_used_for_training": False,
        },
        "paths": {"config": str(config_path), "output": str(output_dir)},
        "safety": {
            "no_external_base_model": True,
            "no_paid_gpu_provisioning": True,
            "no_deployment": True,
            "no_weight_publication": True,
            "training_execution_authorized": (
                config.get("execution_authorization", {}).get("authorized") is True
            ),
        },
        "next_action": (
            "No training action permitted in the current window. Keep this as a dry run; "
            "wait for a separately approved training window before any execution."
        ),
    }


def _require_training_authorization(config: dict, confirm_training_window: bool) -> None:
    policy = config.get("execution_authorization")
    if not isinstance(policy, dict) or policy.get("authorized") is not True:
        raise RuntimeError("training_execution_locked_no_approved_training_window")
    reference = policy.get("authorization_reference")
    if not isinstance(reference, str) or not reference.strip():
        raise RuntimeError("training_execution_locked_authorization_reference_missing")
    if not confirm_training_window:
        raise RuntimeError("training_execution_requires_explicit_window_confirmation")


def run(config_path: Path, output_dir: Path, *, execute: bool,
        device: str, confirm_free_gpu: bool = False,
        confirm_training_window: bool = False) -> dict:
    config_path = config_path.resolve()
    root = ROOT
    config = _read_json(config_path)
    _validate_config(config)
    corpus_path = _resolve(root, config["data"]["source"]).resolve()
    if not corpus_path.is_file():
        raise FileNotFoundError(f"first_training_corpus_not_found:{corpus_path}")
    output_dir = output_dir.resolve()

    if not execute:
        return _plan(config, config_path, corpus_path, output_dir, device)

    # Fail closed before importing the trainer or creating any output artifacts.
    _require_training_authorization(config, confirm_training_window)
    # The programmatic path must enforce the same prohibition as main(): the
    # legacy fixture runner has no preflight gate, training-execution gate or
    # budget controller, so it may never execute even with an authorized config.
    raise RuntimeError(
        "legacy_fixture_training_disabled: no experimental or preliminary model runs are permitted"
    )

    if device == "cuda":
        try:
            import torch
        except ImportError as exc:
            raise RuntimeError("pytorch_required_for_training") from exc
        if not torch.cuda.is_available():
            raise RuntimeError("cuda_requested_but_unavailable")
        if not confirm_free_gpu:
            raise RuntimeError("cuda_requires_explicit_confirmation_that_gpu_is_free_or_already_approved")
    elif device != "cpu":
        raise ValueError("device_must_be_cpu_or_cuda")

    try:
        from .data_pipeline import resolve_stream_source
        from .torch_train import evaluate_stream_loss, train_from_manifest
    except ImportError as exc:
        raise RuntimeError("pytorch_required_for_first_training_execution") from exc

    if output_dir.exists() and any(output_dir.iterdir()):
        raise FileExistsError(f"output_directory_not_empty_refusing_to_overwrite:{output_dir}")
    output_dir.mkdir(parents=True, exist_ok=True)
    corpus_dir = output_dir / "corpus"
    ingested = ingest_jsonl_compact(
        str(corpus_path),
        str(corpus_dir),
        split=tuple(config["data"]["split_ratios"]),
        dataset_name="axyron-first-training-v1-synthetic-test-fixture",
        tokenizer_config={
            "type": config["tokenizer"]["type"],
            "requested_vocab_size": config["tokenizer"]["vocab_size"],
            "special_tokens": config["tokenizer"]["special_tokens"],
            "learned_from": "train",
        },
    )
    manifest_path = Path(ingested["manifest_path"])
    verification = verify_compact_manifest(str(manifest_path))
    counts = verification["counts"]
    for split in ("train", "validation", "test"):
        if int(counts.get(split, 0)) < 1:
            raise ValueError(f"first_training_requires_non_empty_{split}_split")

    tokenizer_config = config["tokenizer"]
    tokenizer = ByteBPETokenizer.train(
        (row["text"] for row in iter_compact_split(str(manifest_path), "train")),
        vocab_size=int(tokenizer_config["vocab_size"]),
        special_tokens=tuple(tokenizer_config.get("special_tokens", ())),
    )
    tokenizer_path = output_dir / "tokenizer.json"
    tokenizer_hash = tokenizer.save(str(tokenizer_path))

    model_values = dict(config["architecture"]["config"])
    requested_vocab_size = int(model_values["vocab_size"])
    model_values["vocab_size"] = len(tokenizer)
    model_config = AtomicModelConfig(**model_values)
    model_config.validate()

    context_length = model_config.context_length
    split_token_counts = {}
    for split in ("train", "validation", "test"):
        token_count, document_count = _token_count(manifest_path, tokenizer, split)
        split_token_counts[split] = {
            "tokens": token_count,
            "documents": document_count,
        }
        if token_count <= context_length:
            raise ValueError(
                f"first_training_{split}_split_too_short:"
                f"{token_count}_tokens_for_context_{context_length}"
            )

    training = config["training"]
    if training.get("streaming") is not True:
        raise ValueError("first_training_requires_streaming")
    if training.get("precision") != "fp32" and device == "cpu":
        raise ValueError("first_training_cpu_mode_requires_fp32")
    run_metadata = {
        "format": "axyron-first-training-run-v1",
        "official_name": MODEL_NAME,
        "classification": config["classification"],
        "config_sha256": _sha256_file(config_path),
        "corpus_source_sha256": _sha256_file(corpus_path),
        "manifest_sha256": ingested["manifest_sha256"],
        "tokenizer_sha256": tokenizer_hash,
        "tokenizer_requested_vocab_size": requested_vocab_size,
        "tokenizer_actual_vocab_size": len(tokenizer),
        "model_config": model_config.to_dict(),
        "total_parameters": model_config.parameter_count(),
        "active_parameters_per_token": model_config.active_parameter_count(),
        "split_counts": counts,
        "split_token_counts": split_token_counts,
        "device": device,
        "precision": training["precision"],
        "training_hyperparameters": training,
        "optimizer": "AdamW",
        "initialization": "random",
        "external_model_weights_used": False,
        "test_split_used_for_training": False,
        "corpus_is_production": False,
    }
    _write_json(output_dir / "run_config.json", run_metadata)

    result = train_from_manifest(
        str(manifest_path),
        output_dir=str(output_dir),
        config=model_config,
        tokenizer_path=str(tokenizer_path),
        streaming=True,
        steps=int(training["steps"]),
        batch_size=int(training["batch_size"]),
        learning_rate=float(training["learning_rate"]),
        eval_interval=int(training["eval_interval"]),
        eval_batches=int(training["eval_batches"]),
        checkpoint_interval=int(training["checkpoint_interval"]),
        warmup_steps=int(training["warmup_steps"]),
        scheduler_type=str(training.get("scheduler", "cosine")),
        grad_accum_steps=int(training["grad_accum_steps"]),
        precision=str(training["precision"]),
        max_grad_norm=float(training["max_grad_norm"]),
        grad_checkpointing=bool(training["grad_checkpointing"]),
        attention_backend="sdpa",
        device=device,
    )

    if result.get("interrupted"):
        raise RuntimeError("first_training_interrupted_checkpoint_preserved")
    if not result.get("corpus_verified"):
        raise RuntimeError("first_training_corpus_verification_missing")
    checkpoint_path = Path(result.get("checkpoint") or output_dir / "checkpoint-last.pt")
    checkpoint_manifest_path = Path(str(checkpoint_path) + ".manifest.json")
    if not checkpoint_path.is_file() or not checkpoint_manifest_path.is_file():
        raise RuntimeError("first_training_checkpoint_artifacts_missing")
    manifest = load_compact_manifest(str(manifest_path))
    test_spec = resolve_stream_source(
        str(manifest_path), manifest, "test", tokenizer, context_length,
        seed=model_config.seed + 2,
    )
    test_loss = evaluate_stream_loss(
        result["model"], test_spec, tokenizer, context_length,
        batch_size=1, batches=1, device=device,
    )
    report = {
        **run_metadata,
        "status": "TRAINING_COMPLETED",
        "training_step": int(result.get("step", training["steps"])),
        "initial_evaluation": result.get("initial_eval"),
        "final_evaluation": result.get("final_eval"),
        "final_training_loss": result.get("final_loss"),
        "training_history": result.get("history", []),
        "test_evaluation": {
            "loss": float(test_loss),
            "perplexity": float(math.exp(test_loss)) if test_loss < 700 else None,
            "reserved_for_evaluation_only": True,
        },
        "checkpoint": str(checkpoint_path),
        "checkpoint_written": checkpoint_path.is_file(),
        "checkpoint_manifest": str(checkpoint_manifest_path),
        "checkpoint_manifest_written": checkpoint_manifest_path.is_file(),
        "tokenizer": str(tokenizer_path),
        "corpus_manifest": str(manifest_path),
        "corpus_verified": True,
        "end_to_end_streaming": bool(result.get("end_to_end_streaming", False)),
        "test_split_used_for_training": False,
        "disclaimer": (
            "Small synthetic fixture and experimental run. This is not a production "
            "corpus, not a capability demonstration, and not the 250B/125K model."
        ),
    }
    _write_json(output_dir / "first_training_report.json", report)
    return report


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        prog="axyron-first-training-v1",
        description="Prepare or explicitly execute the first native AXYRON ATOMIC training run.",
    )
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--preflight", action="store_true",
                        help="Validate config, fixture authorization, environment and output path without writing files or training.")
    parser.add_argument("--execute", action="store_true",
                        help="Actually create artifacts and start the configured training run.")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--confirm-free-gpu", action="store_true",
                        help="Acknowledge that the selected CUDA device is free or already approved.")
    parser.add_argument("--confirm-training-window", action="store_true",
                        help="Confirm a separately approved training window; config authorization is also required.")
    args = parser.parse_args(argv)
    if args.preflight and args.execute:
        parser.error("--preflight and --execute are mutually exclusive")
    if args.execute:
        parser.error("legacy_fixture_training_disabled: no experimental or preliminary model runs are permitted")
    try:
        if args.preflight:
            config_path = args.config.resolve()
            config = _read_json(config_path)
            _validate_config(config)
            corpus_path = _resolve(ROOT, config["data"]["source"]).resolve()
            if not corpus_path.is_file():
                raise FileNotFoundError(f"first_training_corpus_not_found:{corpus_path}")
            result = _preflight(config, config_path, corpus_path, args.out_dir.resolve(), args.device)
        else:
            result = run(
                args.config, args.out_dir, execute=args.execute,
                device=args.device, confirm_free_gpu=args.confirm_free_gpu,
                confirm_training_window=args.confirm_training_window,
            )
    except Exception as exc:
        parser.exit(2, f"first_training_error:{type(exc).__name__}:{exc}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0 if result.get("status") == "PREFLIGHT_PASSED_NO_FILES_WRITTEN_NO_TRAINING_STARTED" else (
        2 if str(result.get("status", "")).startswith("PREFLIGHT_BLOCKED_") else 0
    )


if __name__ == "__main__":
    raise SystemExit(main())
