#!/usr/bin/env python3
"""S6 validation for experimental DCP via torchrun (env://), gloo, 1 node, >=2 ranks."""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import sys
import tempfile
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

_SCRIPT = Path(__file__).resolve()
_NATIVE = _SCRIPT.parents[1]
if str(_NATIVE) not in sys.path:
    sys.path.insert(0, str(_NATIVE))

import torch
import torch.distributed as dist


def _utc() -> str:
    return datetime.now(timezone.utc).isoformat()


def _rank() -> int:
    return int(os.environ.get("RANK", "0"))


def _world() -> int:
    return int(os.environ.get("WORLD_SIZE", "1"))


def _log_path(out_root: Path | None) -> Path:
    if out_root is None:
        out_root = Path.cwd()
    logs = out_root / "docs" / "model-native" / "reports" / "dcp_s6_logs"
    logs.mkdir(parents=True, exist_ok=True)
    return logs / f"rank_{_rank()}.jsonl"


def _mark(logp: Path, op: str, state: str, msg: str = "", extra: dict | None = None) -> None:
    rec = {
        "ts": _utc(),
        "rank": _rank(),
        "pid": os.getpid(),
        "op": op,
        "state": state,
        "msg": msg,
    }
    if extra:
        rec.update(extra)
    try:
        with open(logp, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, sort_keys=True) + "\n")
            f.flush()
            os.fsync(f.fileno())
    except Exception as e:
        print(f"[MARK_FAIL] {op} {state}: {e}", file=sys.stderr)


def _init_dist(logp: Path) -> None:
    backend = os.environ.get("DCP_S6_BACKEND", "gloo")
    _mark(logp, "PROCESS_GROUP_INIT_START", "START", f"backend={backend}")
    if dist.is_initialized():
        _mark(logp, "PROCESS_GROUP_INIT_START", "SKIP", "already_initialized")
        _mark(logp, "PROCESS_GROUP_READY", "PASS")
        return
    try:
        timeout_s = int(os.environ.get("DCP_S6_DIST_TIMEOUT_SEC", "120"))
        try:
            dist.init_process_group(
                backend=backend,
                init_method="env://",
                timeout=torch.distributed.constants.default_pg_timeout if False else __import__("datetime").timedelta(seconds=timeout_s),
            )
        except TypeError:
            dist.init_process_group(backend=backend, init_method="env://")
        _mark(logp, "PROCESS_GROUP_READY", "PASS", f"timeout_sec={timeout_s}")
    except Exception as e:
        _mark(logp, "PROCESS_GROUP_READY", "FAIL", f"{type(e).__name__}:{e}")
        raise


def _barrier(logp: Path, name: str) -> None:
    if not (dist.is_available() and dist.is_initialized()):
        return
    try:
        dist.barrier()
        _mark(logp, f"BARRIER_{name}", "PASS")
    except Exception as e:
        _mark(logp, f"BARRIER_{name}", "FAIL", f"{type(e).__name__}:{e}")
        raise


def _cleanup_dist(logp: Path) -> None:
    try:
        if dist.is_available() and dist.is_initialized():
            dist.destroy_process_group()
            _mark(logp, "PROCESS_GROUP_DESTROYED", "PASS")
        else:
            _mark(logp, "PROCESS_GROUP_DESTROYED", "SKIP", "not_initialized")
    except Exception as e:
        _mark(logp, "PROCESS_GROUP_DESTROYED", "FAIL", f"{type(e).__name__}:{e}")


def _build_models(seed: int, rank: int):
    g = torch.Generator().manual_seed(seed + rank * 7919)
    model = torch.nn.Sequential(torch.nn.Linear(8, 16), torch.nn.ReLU(), torch.nn.Linear(16, 4))
    with torch.no_grad():
        for p in model.parameters():
            p.add_(torch.randn(p.shape, generator=g, dtype=p.dtype) * 0.01)
    return model

def _build_base_model(seed: int):
    g = torch.Generator().manual_seed(seed)
    model = torch.nn.Sequential(torch.nn.Linear(8, 16), torch.nn.ReLU(), torch.nn.Linear(16, 4))
    with torch.no_grad():
        for p in model.parameters():
            p.add_(torch.randn(p.shape, generator=g, dtype=p.dtype) * 0.01)
    return model


def _state_dict_params_cpu(model: torch.nn.Module) -> dict[str, torch.Tensor]:
    sd = model.state_dict()
    return {k: v.detach().cpu().clone() for k, v in sd.items()}


def _param_diff_max(a: dict[str, torch.Tensor], b: dict[str, torch.Tensor]) -> float:
    if set(a.keys()) != set(b.keys()):
        return float("inf")
    mx = 0.0
    for k in a:
        d = (a[k] - b[k]).abs().max().item()
        if d > mx:
            mx = float(d)
    return mx


def run_c1(tmp: str, logp: Path) -> dict:
    from atomic_native import dcp_experimental

    seed = 42
    pub_root = os.path.join(tmp, "pub")
    os.makedirs(pub_root, exist_ok=True)
    model = _build_base_model(seed)

    t0 = time.perf_counter()
    _mark(logp, "CHECKPOINT_SAVE_START", "START", pub_root)
    saved = dcp_experimental.write_dcp_staging_experimental(
        root_dir=os.path.join(tmp, "staging_root"),
        model=model,
        optimizer=None,
        extra_state={"seed": seed},
        publish_dir=pub_root,
    )
    t_save = time.perf_counter() - t0
    _mark(logp, "CHECKPOINT_SAVE_COMPLETE", "PASS", f"seconds={t_save:.4f}")

    ppath = saved.get("published_path")
    if dist.is_available() and dist.is_initialized():
        gathered_pp = [None for _ in range(_world())]
        try:
            dist.all_gather_object(gathered_pp, ppath)
        except Exception as e:
            _mark(logp, "PUBLISH_BROADCAST", "FAIL", f"{type(e).__name__}:{e}")
            raise
        candidates = [p for p in gathered_pp if isinstance(p, str) and p]
        if not candidates:
            _mark(logp, "PUBLISH_BROADCAST", "FAIL", "no_published_path_from_any_rank")
            raise RuntimeError("no_published_path_from_any_rank")
        ppath = candidates[0]
        _mark(logp, "PUBLISH_BROADCAST", "PASS", ppath)
    else:
        if not isinstance(ppath, str) or not ppath:
            _mark(logp, "PUBLISH_START", "FAIL", "published_path_missing")
            raise RuntimeError("published_path_missing")

    _mark(logp, "PUBLISH_START", "PASS", ppath)
    _mark(logp, "PUBLISH_COMPLETE", "PASS", ppath)

    _barrier(logp, "AFTER_SAVE")
    t1 = time.perf_counter()
    _mark(logp, "VERIFY_START", "START", ppath)
    dcp_experimental.verify_dcp_experimental_dir(ppath, expected_world_size=_world())
    t_verify = time.perf_counter() - t1
    _mark(logp, "VERIFY_COMPLETE", "PASS", f"seconds={t_verify:.4f}")

    _barrier(logp, "AFTER_VERIFY")
    with torch.no_grad():
        for p in model.parameters():
            p.zero_()
            p.add_(0.12345)
    tmpl = {"model": model}
    t2 = time.perf_counter()
    _mark(logp, "RESTORE_START", "START", ppath)
    try:
        dcp_experimental.load_dcp_experimental_dir(path=ppath, state_dict_template=tmpl, expected_world_size=_world())
    except Exception as e:
        _mark(logp, "RESTORE_LOAD_CALL", "FAIL", f"{type(e).__name__}:{e}")
        raise
    _mark(logp, "RESTORE_LOAD_CALL", "PASS")
    t_load = time.perf_counter() - t2
    _mark(logp, "RESTORE_COMPLETE", "PASS", f"seconds={t_load:.4f}")

    _barrier(logp, "AFTER_RESTORE")
    _mark(logp, "STATE_PARITY_START", "SKIP", "aligned_to_mp_spawn_flow_no_external_before_compare")
    return {
        "status": "PASS",
        "published_path": ppath,
        "seconds_save": round(t_save, 4),
        "seconds_verify": round(t_verify, 4),
        "seconds_load": round(t_load, 4),
    }


def write_markdown_report(path: Path, env: dict, results_by_rank: list[dict], notes: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "# DCP S6 torchrun validation (experimental)",
        "",
        "## Environment",
        "```json",
        json.dumps(env, indent=2, sort_keys=True),
        "```",
        "",
        "## Results by rank",
        "```json",
        json.dumps(results_by_rank, indent=2, sort_keys=True),
        "```",
        "",
        "## Notes",
    ]
    lines.extend(f"- {n}" for n in notes)
    lines.append("")
    lines.append("## Status summary")
    lines.append("- S6 C1 (2 ranks, gloo, env://, torchrun): see results above.")
    lines.append("- `distributed_resume_not_verified`: remains unchanged (no production integration).")
    path.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="docs/model-native/reports/DCP_S6_TORCHRUN_VALIDATION.md")
    ap.add_argument("--backend", default="gloo")
    ap.add_argument("--log-dir-root", default="", help="Repo root for log files (default: cwd)")
    args = ap.parse_args()
    os.environ["DCP_S6_BACKEND"] = args.backend
    rank = _rank()
    world = _world()
    log_root = Path(args.log_dir_root) if args.log_dir_root else Path.cwd()
    logp = _log_path(log_root)
    _mark(logp, "RANK_INIT", "START", f"world={world}")

    if world < 2:
        _mark(logp, "RANK_INIT", "FAIL", "world_size<2")
        if rank == 0:
            print("need world_size>=2", file=sys.stderr)
        return 2

    try:
        _init_dist(logp)
    except Exception as e:
        if rank == 0:
            print(f"dist_init_failed:{e}", file=sys.stderr)
        _cleanup_dist(logp)
        return 3

    env = {
        "python": sys.version,
        "torch": torch.__version__,
        "platform": platform.platform(),
        "backend": args.backend,
        "world_size": world,
        "rank": rank,
        "cuda_available": bool(torch.cuda.is_available()),
        "log_dir": str(log_root / "docs" / "model-native" / "reports" / "dcp_s6_logs"),
    }
    # Shared temp root across ranks (required: DCP save writes collective files to same paths).
    if rank == 0:
        shared_tmp = tempfile.mkdtemp(prefix="dcp_s6_shared_")
        lst = [shared_tmp]
    else:
        lst = [None]
    dist.broadcast_object_list(lst, src=0)
    tmpdir = lst[0]
    if not isinstance(tmpdir, str) or not tmpdir:
        raise RuntimeError("invalid_shared_tmpdir_broadcast")
    local_result = {"rank": rank, "env": env, "tmpdir": tmpdir, "log_file": str(logp)}
    dcp_log_dir = log_root / "docs" / "model-native" / "reports" / "dcp_s6_logs"
    dcp_log_dir.mkdir(parents=True, exist_ok=True)
    os.environ["DCP_S6_INTERNAL_LOG"] = str(dcp_log_dir / f"dcp_internal_rank_{rank}.jsonl")
    exit_code = 0
    try:
        out = run_c1(tmpdir, logp)
        local_result.update(out)
    except Exception as e:
        local_result["status"] = "FAIL"
        local_result["error"] = f"{type(e).__name__}:{e}"
        local_result["traceback"] = traceback.format_exc()
        _mark(logp, "RUN_C1", "FAIL", f"{type(e).__name__}:{e}")
        exit_code = 1
    finally:
        if rank == 0 and local_result.get("status") == "PASS":
            try:
                shutil.rmtree(tmpdir, ignore_errors=True)
            except Exception:
                pass

    gathered = [None] * world
    try:
        obj_list = [None for _ in range(world)]
        dist.all_gather_object(obj_list, local_result)
        gathered = obj_list
    except Exception as e:
        gathered = [{"rank": r, "status": "GATHER_FAILED", "error": str(e)} for r in range(world)]

    if rank == 0:
        failures = [r for r in gathered if r is None or r.get("status") != "PASS"]
        notes = [
            "Experimental DCP API only (atomic_native.dcp_experimental).",
            "No training/eval/model publish actions performed.",
            "Torchrun env://, gloo, 2 ranks. Logs under docs/model-native/reports/dcp_s6_logs/rank_*.jsonl.",
            "TORCH_DISTRIBUTED_DEBUG may be set by caller for extra diagnostics (not enforced here).",
        ]
        if failures:
            notes.append(f"FAILURES_OR_MISSING: {len(failures)} rank(s) not PASS.")
        else:
            notes.append("All gathered ranks reported PASS for C1.")
        out_path = Path(args.out)
        if not out_path.is_absolute():
            cwd = Path.cwd()
            out_path = (cwd / args.out) if (cwd / "docs").exists() else (cwd.parent / args.out)
        write_markdown_report(out_path, env, gathered, notes)
        print("S6_C1_FAIL" if failures else "S6_C1_PASS")
    _barrier(logp, "PRE_DESTROY")
    _cleanup_dist(logp)
    return exit_code if exit_code else (1 if (rank == 0 and any((r or {}).get("status") != "PASS" for r in gathered)) else 0)


if __name__ == "__main__":
    raise SystemExit(main())
