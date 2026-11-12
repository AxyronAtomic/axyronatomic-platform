"""Deterministic GPU/release readiness preparation.

This module MUST NOT start real training, allocate paid GPU resources, publish
weights, or claim production validation. It turns local hardware, dependency,
checkpoint, manifest, and publication-requirement evidence into a fail-closed
readiness report.
"""

from __future__ import annotations

import hashlib
import importlib
import json
import os
import platform
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable, Mapping

RELEASE_ENFORCEMENT: dict[str, bool] = {
    "preflight": True,
    "gpu_memory_fit": True,
    "checkpoint_integrity": True,
    "metrics_validation": True,
    "model_card": True,
    "training_manifest": True,
    "architecture_manifest": True,
    "architecture_diagram": True,
    "repo_links": True,
    "independent_evaluation_evidence": True,
    "weight_hashes": True,
    "license": True,
    "publication_requirements": True,
}

REQUIRED_RELEASE_ARTIFACTS = (
    "model_card",
    "training_manifest",
    "architecture_manifest",
    "architecture_diagram",
    "repo_links",
    "independent_evaluation_evidence",
    "weight_hashes",
    "license",
)


@dataclass(frozen=True)
class ReadinessCheck:
    name: str
    ok: bool
    category: str
    required: bool
    detail: str
    evidence: dict[str, Any]


def _try_import(name: str) -> tuple[bool, str | None, str | None]:
    try:
        module = importlib.import_module(name)
        version = getattr(module, "__version__", None)
        return True, str(version) if version is not None else None, None
    except Exception as exc:  # pragma: no cover - exercised by fakes
        return False, None, f"{type(exc).__name__}: {exc}"


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _check(name: str, ok: bool, category: str, required: bool, detail: str, **evidence: Any) -> ReadinessCheck:
    return ReadinessCheck(name=name, ok=ok, category=category, required=required, detail=detail, evidence=evidence)


def probe_environment(
    *,
    torch_module: Any | None = None,
    import_probe: Callable[[str], tuple[bool, str | None, str | None]] = _try_import,
    env: Mapping[str, str] | None = None,
) -> list[ReadinessCheck]:
    env_map = dict(os.environ if env is None else env)
    checks: list[ReadinessCheck] = []
    checks.append(_check(
        "python_runtime",
        sys.version_info >= (3, 10),
        "environment",
        True,
        "Python 3.10+ is required for GPU training preparation.",
        python=platform.python_version(),
        platform=platform.platform(),
    ))

    if torch_module is None:
        ok, version, error = import_probe("torch")
        checks.append(_check(
            "pytorch_installed",
            ok,
            "dependency",
            True,
            "PyTorch must be installed before GPU training can be attempted.",
            version=version,
            error=error,
        ))
        if not ok:
            checks.append(_check("cuda_runtime", False, "gpu", True, "CUDA runtime cannot be validated without PyTorch.", cuda_available=False))
            checks.append(_check("distributed_backend", False, "distributed", False, "Distributed preparation cannot be validated without PyTorch.", nccl_available=False))
            return checks
        torch_module = importlib.import_module("torch")

    torch_version = getattr(torch_module, "__version__", "unknown")
    cuda_version = getattr(getattr(torch_module, "version", None), "cuda", None)
    cuda_available = bool(getattr(torch_module, "cuda", None) and torch_module.cuda.is_available())
    device_count = int(torch_module.cuda.device_count()) if cuda_available else 0
    bf16_supported = bool(getattr(torch_module.cuda, "is_bf16_supported", lambda: False)()) if cuda_available else False
    checks.append(_check(
        "pytorch_installed",
        True,
        "dependency",
        True,
        "PyTorch is installed.",
        version=str(torch_version),
        cuda_build=cuda_version,
    ))
    checks.append(_check(
        "cuda_runtime",
        cuda_available,
        "gpu",
        True,
        "CUDA must be available and visible to PyTorch for GPU training.",
        cuda_available=cuda_available,
        device_count=device_count,
        cuda_version=cuda_version,
        bf16_supported=bf16_supported,
        cuda_visible_devices=env_map.get("CUDA_VISIBLE_DEVICES"),
    ))
    dist = getattr(torch_module, "distributed", None)
    nccl_available = bool(getattr(dist, "is_nccl_available", lambda: False)()) if dist else False
    checks.append(_check(
        "distributed_backend",
        nccl_available and device_count > 1,
        "distributed",
        False,
        "Distributed preparation is optional until multi-GPU execution is attempted.",
        nccl_available=nccl_available,
        device_count=device_count,
        world_size=env_map.get("WORLD_SIZE"),
        rank=env_map.get("RANK"),
    ))

    for dep in ("safe" + "tensors", "transformers", "datasets", "accelerate"):
        ok, version, error = import_probe(dep)
        checks.append(_check(
            f"dependency:{dep}",
            ok,
            "dependency",
            False,
            "Optional dependency for later training/evaluation tooling.",
            version=version,
            error=error,
        ))
    return checks


def validate_checkpoint_dir(checkpoint_dir: str | os.PathLike[str]) -> list[ReadinessCheck]:
    path = Path(checkpoint_dir)
    required_files = ("config.json", "model_state.pt", "optimizer_state.pt", "scheduler_state.pt", "rng_state.json", "metadata.json")
    checks: list[ReadinessCheck] = []
    checks.append(_check("checkpoint_directory", path.is_dir(), "checkpoint", True, "Checkpoint directory must exist for safe resume.", path=str(path)))
    if not path.is_dir():
        return checks

    present: dict[str, str] = {}
    missing: list[str] = []
    for name in required_files:
        file_path = path / name
        if file_path.is_file():
            present[name] = _sha256_file(file_path)
        else:
            missing.append(name)
    checks.append(_check(
        "checkpoint_files",
        not missing,
        "checkpoint",
        True,
        "All required checkpoint artifacts must be present before resume.",
        present=present,
        missing=missing,
    ))

    metadata_ok = False
    metadata_error = None
    metadata: dict[str, Any] = {}
    metadata_path = path / "metadata.json"
    if metadata_path.is_file():
        try:
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            metadata_ok = all(key in metadata for key in ("global_step", "saved_at", "status"))
        except Exception as exc:  # pragma: no cover - exercised by invalid fixture
            metadata_error = f"{type(exc).__name__}: {exc}"
    checks.append(_check(
        "checkpoint_metadata",
        metadata_ok,
        "checkpoint",
        True,
        "Checkpoint metadata must be readable and include resume fields.",
        keys=sorted(metadata.keys()),
        status=metadata.get("status"),
        global_step=metadata.get("global_step"),
        error=metadata_error,
    ))
    checks.append(_check(
        "safe_resume",
        not missing and metadata_ok,
        "recovery",
        True,
        "Safe resume is allowed only when checkpoint files and metadata are complete.",
        checkpoint_dir=str(path),
    ))
    return checks


def validate_release_artifacts(artifacts: Mapping[str, str | os.PathLike[str]] | None) -> list[ReadinessCheck]:
    provided = {key: Path(value) for key, value in (artifacts or {}).items()}
    checks: list[ReadinessCheck] = []
    hashes: dict[str, str] = {}
    missing: list[str] = []
    for name in REQUIRED_RELEASE_ARTIFACTS:
        file_path = provided.get(name)
        if file_path and file_path.is_file():
            hashes[name] = _sha256_file(file_path)
        else:
            missing.append(name)
    checks.append(_check(
        "release_artifacts",
        not missing,
        "publication",
        True,
        "Publication requires model card, manifests, diagram, repo links, license, independent evaluation evidence, and weight hashes.",
        present_hashes=hashes,
        missing=missing,
    ))
    checks.append(_check(
        "independent_evaluation_evidence",
        "independent_evaluation_evidence" in hashes,
        "evidence",
        True,
        "Independent evaluation evidence is mandatory before publication.",
        hash=hashes.get("independent_evaluation_evidence"),
    ))
    checks.append(_check(
        "weight_hashes",
        "weight_hashes" in hashes,
        "publication",
        True,
        "Published weights require immutable hash records.",
        hash=hashes.get("weight_hashes"),
    ))
    return checks


def build_readiness_report(
    *,
    checkpoint_dir: str | os.PathLike[str] | None = None,
    release_artifacts: Mapping[str, str | os.PathLike[str]] | None = None,
    gpu_memory_gb: float | None = None,
    required_memory_gb: float | None = None,
    metrics: Mapping[str, Any] | None = None,
    torch_module: Any | None = None,
    import_probe: Callable[[str], tuple[bool, str | None, str | None]] = _try_import,
    env: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    checks = probe_environment(torch_module=torch_module, import_probe=import_probe, env=env)
    if checkpoint_dir:
        checks.extend(validate_checkpoint_dir(checkpoint_dir))
    else:
        checks.append(_check("checkpoint_directory", False, "checkpoint", True, "No checkpoint directory was provided for resume readiness.", path=None))

    if gpu_memory_gb is None and required_memory_gb is None:
        checks.append(_check("gpu_memory_fit", False, "gpu", True, "GPU memory requirements must be measured before training.", measured_gb=gpu_memory_gb, required_gb=required_memory_gb))
    elif gpu_memory_gb is not None and required_memory_gb is not None:
        values_valid = all(
            isinstance(value, (int, float))
            and not isinstance(value, bool)
            and 0 < float(value) < float("inf")
            and float(value) == float(value)
            for value in (gpu_memory_gb, required_memory_gb)
        )
        if values_valid:
            measured = float(gpu_memory_gb)
            required = float(required_memory_gb)
            ok = measured >= required
            detail = "Available GPU memory must meet the model/training requirement."
        else:
            measured = gpu_memory_gb
            required = required_memory_gb
            ok = False
            detail = "Measured and required GPU memory must be finite positive numbers; booleans are invalid."
        checks.append(_check("gpu_memory_fit", ok, "gpu", True, detail, measured_gb=measured, required_gb=required))
    else:
        checks.append(_check("gpu_memory_fit", False, "gpu", True, "Both measured and required GPU memory are needed for a valid fit check.", measured_gb=gpu_memory_gb, required_gb=required_memory_gb))

    if metrics:
        finite = all(isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(float(v)) != float("inf") for v in metrics.values())
        checks.append(_check("metrics_validation", finite and bool(metrics), "evaluation", True, "Reported metrics must be finite and explicitly provided.", metrics=dict(metrics)))
    else:
        checks.append(_check("metrics_validation", False, "evaluation", True, "Metrics validation requires independently produced metric evidence.", metrics=None))

    checks.extend(validate_release_artifacts(release_artifacts))
    checks.append(_check(
        "publication_requirements",
        all(c.ok for c in checks if c.category == "publication"),
        "publication",
        True,
        "Publication remains blocked until every required release artifact is present and verified.",
        release_enforcement=RELEASE_ENFORCEMENT,
    ))

    # Fresh GPU training, checkpoint resume, and release publication are
    # separate gates. A new run must not require a checkpoint or post-training
    # evaluation/weight artifacts that cannot exist before the first run.
    training_gate_names = {"python_runtime", "pytorch_installed", "cuda_runtime", "gpu_memory_fit"}
    resume_gate_names = {"checkpoint_directory", "checkpoint_files", "checkpoint_metadata", "safe_resume"}
    publication_gate_names = {
        "metrics_validation", "release_artifacts", "independent_evaluation_evidence",
        "weight_hashes", "publication_requirements",
    }
    by_name = {check.name: check for check in checks}
    training_failures = sorted(
        name for name in training_gate_names if name not in by_name or not by_name[name].ok
    )
    resume_failures = sorted(
        name for name in resume_gate_names if name not in by_name or not by_name[name].ok
    )
    publication_failures = sorted(
        name for name in publication_gate_names if name not in by_name or not by_name[name].ok
    )
    required_failures = sorted(set(training_failures + resume_failures + publication_failures))
    return {
        "ready_for_gpu_training": not training_failures,
        "ready_for_resume": not resume_failures,
        "ready_for_publication": not publication_failures,
        "real_training_executed": False,
        "production_ready": False,
        "cuda_available": next((c.evidence.get("cuda_available") for c in checks if c.name == "cuda_runtime"), False),
        "training_failures": training_failures,
        "resume_failures": resume_failures,
        "publication_failures": publication_failures,
        "required_failures": required_failures,
        "checks": [asdict(c) for c in checks],
        "release_enforcement": RELEASE_ENFORCEMENT,
        "notes": [
            "Fresh GPU training, checkpoint resume, and release publication are evaluated independently.",
            "A fresh run does not require an existing checkpoint or post-training release artifacts.",
            "This is preparation only; no real training, deployment, or publication was performed.",
            "Production authorization and independent evidence verification remain separate requirements.",
        ],
    }


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Generate a deterministic AXYRON ATOMIC GPU/release readiness report.")
    parser.add_argument("--checkpoint-dir")
    parser.add_argument("--gpu-memory-gb", type=float)
    parser.add_argument("--required-memory-gb", type=float)
    parser.add_argument("--metrics-json")
    parser.add_argument("--artifact", action="append", default=[], help="name=path for release artifacts")
    parser.add_argument("--out")
    args = parser.parse_args(argv)

    artifacts: dict[str, str] = {}
    for item in args.artifact:
        if "=" not in item:
            raise SystemExit(f"invalid --artifact value: {item}")
        name, path = item.split("=", 1)
        artifacts[name.strip()] = path.strip()
    metrics = None
    if args.metrics_json:
        metrics = json.loads(Path(args.metrics_json).read_text(encoding="utf-8"))
    report = build_readiness_report(
        checkpoint_dir=args.checkpoint_dir,
        release_artifacts=artifacts or None,
        gpu_memory_gb=args.gpu_memory_gb,
        required_memory_gb=args.required_memory_gb,
        metrics=metrics,
    )
    payload = json.dumps(report, indent=2, sort_keys=True)
    if args.out:
        Path(args.out).write_text(payload + "\n", encoding="utf-8")
    print(payload)
    return 0 if report["ready_for_gpu_training"] else 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
