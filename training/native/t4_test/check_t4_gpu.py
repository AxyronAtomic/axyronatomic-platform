#!/usr/bin/env python3
"""Pre-flight GPU/environment/commit-coherence check for audited T4 preparation.

This script does not start training. It validates:
- real NVIDIA T4 + CUDA + basic CUDA op capability (when required),
- audited native-engine commit is checked out in the engine repo,
- T4 preparation commit/scripts are present in the prep repo,
- the relation between audited engine commit and prep commit is coherent,
- output directory is explicitly persistent when requested.

It exits non-zero on any discrepancy. No silent fallback.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import subprocess
import sys
from pathlib import Path


AUDITED_ENGINE_COMMIT = "7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20"
AUDITED_BRANCH = "feat/phase11-native-completion"
REQUIRED_T4_SCRIPTS = (
    "training/native/t4_test/check_t4_gpu.py",
    "training/native/t4_test/generate_tiny_corpus.py",
    "training/native/t4_test/make_t4_experiment.py",
    "training/native/t4_test/run_t4_experiment.py",
    "training/native/t4_test/t4_safe_config.json",
    "training/native/t4_test/AXYRON_ATOMIC2_T4_manual_test.ipynb",
    "training/native/t4_test/README.md",
    "docs/model-native/T4_GPU_TEST_PLAN.md",
)
REQUIRED_ENGINE_PATHS = (
    "training/native/atomic_native/torch_train.py",
    "training/native/atomic_native/resource_estimate.py",
    "training/native/atomic_native/evaluate.py",
    "training/native/atomic_native/dataset.py",
    "training/native/atomic_native/corpus.py",
    "tests/model-native/test_native_engine.py",
    "docs/model-native/NATIVE_ENGINE.md",
)


def git_output(repo: Path, *args: str) -> str | None:
    try:
        result = subprocess.run(
            ["git", "-C", str(repo), *args],
            check=True,
            capture_output=True,
            text=True,
        )
        return result.stdout.strip()
    except Exception:
        return None


def is_ancestor(repo: Path, ancestor: str, descendant: str) -> bool | None:
    try:
        subprocess.run(
            ["git", "-C", str(repo), "merge-base", "--is-ancestor", ancestor, descendant],
            check=True,
            capture_output=True,
            text=True,
        )
        return True
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 1:
            return False
        return None
    except Exception:
        return None


def is_persistent_out_dir(path: Path) -> tuple[bool, str]:
    resolved = path.resolve()
    text = str(resolved)
    if text.startswith("/content") and not text.startswith("/content/drive"):
        return False, "out_dir_under_ephemeral_/content"
    if text.startswith("/tmp") or text.startswith("/var/tmp"):
        return False, "out_dir_under_tmp"
    # Colab persistent evidence should be on mounted Drive.
    if "/content/drive" in text or "/MyDrive" in text:
        return True, "google_drive_path"
    # Non-Colab/local persistent paths are acceptable when explicitly chosen.
    return True, "non_ephemeral_path"


def file_blob(repo: Path, commit: str, relpath: str) -> str | None:
    try:
        result = subprocess.run(
            ["git", "-C", str(repo), "rev-parse", f"{commit}:{relpath}"],
            check=True,
            capture_output=True,
            text=True,
        )
        return result.stdout.strip()
    except Exception:
        return None


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="check_t4_gpu")
    parser.add_argument("--engine-repo-root", default=".", help="Repo checkout containing audited native engine")
    parser.add_argument("--repo-root", dest="engine_repo_root_alias", help="Alias for --engine-repo-root")
    parser.add_argument("--prep-repo-root", default=None, help="Repo checkout containing T4 prep scripts/commit")
    parser.add_argument("--scripts-dir", default=None, help="Directory containing t4_test scripts (defaults to prep repo scripts path)")
    parser.add_argument("--expected-engine-commit", default=AUDITED_ENGINE_COMMIT)
    parser.add_argument("--expected-commit", dest="expected_engine_commit_alias", help="Alias for --expected-engine-commit")
    parser.add_argument("--expected-prep-commit", required=True, help="Exact immutable T4 preparation commit SHA")
    parser.add_argument("--out")
    parser.add_argument("--out-dir")
    parser.add_argument("--require-t4", action="store_true")
    parser.add_argument("--require-cuda", action="store_true")
    parser.add_argument("--require-persistent-out-dir", action="store_true")
    parser.add_argument("--skip-engine-file-check", action="store_true")
    args = parser.parse_args(argv)

    engine_repo = Path(args.engine_repo_root_alias or args.engine_repo_root).resolve()
    prep_repo = Path(args.prep_repo_root or engine_repo).resolve()
    expected_engine = args.expected_engine_commit_alias or args.expected_engine_commit
    expected_prep = args.expected_prep_commit
    if len(expected_prep) != 40 or any(ch not in "0123456789abcdef" for ch in expected_prep.lower()):
        raise SystemExit("expected_prep_commit_must_be_full_40_char_sha")
    scripts_dir = Path(args.scripts_dir).resolve() if args.scripts_dir else (prep_repo / "training" / "native" / "t4_test")

    report = {
        "audited_branch": AUDITED_BRANCH,
        "audited_engine_commit": AUDITED_ENGINE_COMMIT,
        "expected_engine_commit": expected_engine,
        "expected_prep_commit": expected_prep,
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "engine_repo_root": str(engine_repo),
        "prep_repo_root": str(prep_repo),
        "scripts_dir": str(scripts_dir),
        "engine_git_head": git_output(engine_repo, "rev-parse", "HEAD"),
        "engine_git_branch": git_output(engine_repo, "branch", "--show-current"),
        "prep_git_head": git_output(prep_repo, "rev-parse", "HEAD"),
        "prep_git_branch": git_output(prep_repo, "branch", "--show-current"),
        "commit_relation": None,
        "torch": None,
        "cuda_available": False,
        "gpu_name": None,
        "gpu_count": 0,
        "vram_total_gib": None,
        "vram_free_gib": None,
        "fp16_supported": None,
        "bf16_supported": None,
        "cuda_op_ok": None,
        "t4_detected": False,
        "t4_scripts_present": {},
        "engine_paths_present": {},
        "engine_file_blobs_match_expected": None,
        "out_dir": None,
        "out_dir_persistent": None,
        "out_dir_persistence_reason": None,
        "errors": [],
    }

    if expected_engine and report["engine_git_head"] != expected_engine:
        report["errors"].append(
            f"engine_commit_mismatch:expected={expected_engine}:actual={report['engine_git_head']}"
        )
    if expected_prep and report["prep_git_head"] != expected_prep:
        report["errors"].append(
            f"prep_commit_mismatch:expected={expected_prep}:actual={report['prep_git_head']}"
        )

    # Commit relationship checks (no silent acceptance).
    if expected_prep and expected_engine:
        if expected_prep == expected_engine:
            report["errors"].append("prep_commit_must_differ_from_engine_commit_for_t4_scripts")
        relation = is_ancestor(prep_repo, expected_engine, expected_prep)
        report["commit_relation"] = {
            "engine_is_ancestor_of_prep": relation,
            "checked_in_repo": str(prep_repo),
        }
        if relation is False:
            report["errors"].append(
                f"commit_relation_invalid:expected_engine_not_ancestor_of_prep:{expected_engine}:{expected_prep}"
            )
        elif relation is None:
            # fallback: check engine repo contains engine commit and prep commit contains scripts by path
            report["errors"].append("commit_relation_unverifiable_in_prep_repo")

    # Required T4 scripts/files present in prep checkout/scripts dir.
    missing_scripts = []
    for rel in REQUIRED_T4_SCRIPTS:
        path = scripts_dir / Path(rel).name if rel.startswith("training/native/t4_test/") else (prep_repo / rel)
        present = path.exists()
        report["t4_scripts_present"][rel] = {"path": str(path), "present": present}
        if not present:
            missing_scripts.append(rel)
    if missing_scripts:
        report["errors"].append("missing_t4_prep_files:" + ",".join(missing_scripts))

    # Audited engine files must exist and match audited engine commit blobs when possible.
    if not args.skip_engine_file_check:
        engine_missing = []
        blob_mismatches = []
        for rel in REQUIRED_ENGINE_PATHS:
            path = engine_repo / rel
            present = path.exists()
            expected_blob = file_blob(engine_repo, expected_engine, rel) if expected_engine else None
            actual_blob = file_blob(engine_repo, "HEAD", rel)
            blob_ok = (expected_blob is not None and actual_blob == expected_blob)
            report["engine_paths_present"][rel] = {
                "path": str(path),
                "present": present,
                "expected_blob": expected_blob,
                "head_blob": actual_blob,
                "matches_expected_engine_commit": blob_ok if expected_blob else None,
            }
            if not present:
                engine_missing.append(rel)
            if expected_blob and not blob_ok:
                blob_mismatches.append(rel)
        if engine_missing:
            report["errors"].append("missing_audited_engine_files:" + ",".join(engine_missing))
        if blob_mismatches:
            report["errors"].append("engine_files_do_not_match_audited_commit:" + ",".join(blob_mismatches))
        report["engine_file_blobs_match_expected"] = len(engine_missing) == 0 and len(blob_mismatches) == 0

    # Persistent output dir check (explicit/manual Drive mount expected in Colab).
    out_dir = Path(args.out_dir).resolve() if args.out_dir else (Path(args.out).resolve().parent if args.out else None)
    if out_dir is not None:
        persistent, reason = is_persistent_out_dir(out_dir)
        report["out_dir"] = str(out_dir)
        report["out_dir_persistent"] = persistent
        report["out_dir_persistence_reason"] = reason
        if args.require_persistent_out_dir and not persistent:
            report["errors"].append(f"out_dir_not_persistent:{out_dir}:{reason}")

    try:
        import torch

        report["torch"] = {
            "version": torch.__version__,
            "cuda_version": getattr(torch.version, "cuda", None),
        }
        report["cuda_available"] = bool(torch.cuda.is_available())
        if torch.cuda.is_available():
            count = torch.cuda.device_count()
            report["gpu_count"] = count
            name = torch.cuda.get_device_name(0)
            report["gpu_name"] = name
            report["t4_detected"] = "T4" in str(name).upper()
            free_bytes, total_bytes = torch.cuda.mem_get_info(0)
            report["vram_total_gib"] = round(total_bytes / (1024 ** 3), 3)
            report["vram_free_gib"] = round(free_bytes / (1024 ** 3), 3)
            try:
                major, _minor = torch.cuda.get_device_capability(0)
                report["fp16_supported"] = major >= 5
                report["bf16_supported"] = bool(torch.cuda.is_bf16_supported())
            except Exception as exc:  # pragma: no cover
                report["errors"].append(f"dtype_capability_check_failed:{exc}")
            try:
                a = torch.randn((64, 64), device="cuda", dtype=torch.float16)
                b = torch.randn((64, 64), device="cuda", dtype=torch.float16)
                c = torch.matmul(a, b)
                report["cuda_op_ok"] = bool(c.is_cuda and c.dtype == torch.float16)
            except Exception as exc:  # pragma: no cover
                report["cuda_op_ok"] = False
                report["errors"].append(f"cuda_fp16_op_failed:{exc}")
        else:
            report["errors"].append("cuda_not_available")
    except Exception as exc:
        report["errors"].append(f"torch_import_failed:{exc}")

    if args.require_cuda and not report["cuda_available"]:
        if "cuda_required_but_unavailable" not in report["errors"] and "cuda_not_available" not in report["errors"]:
            report["errors"].append("cuda_required_but_unavailable")
    if args.require_t4 and not report["t4_detected"]:
        report["errors"].append(f"t4_required_but_not_detected:{report['gpu_name']}")
    if args.require_cuda and report["cuda_op_ok"] is False:
        report["errors"].append("cuda_op_check_failed")

    report["ok"] = len(report["errors"]) == 0
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2, sort_keys=True), encoding="utf-8")
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
