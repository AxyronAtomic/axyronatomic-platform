#!/usr/bin/env python3
"""Diagnóstico: load DCP experimental con state_dict plano (no módulo)."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import traceback
from datetime import datetime, timezone
from pathlib import Path

_SCRIPT = Path(__file__).resolve()
_NATIVE = _SCRIPT.parents[1]
if str(_NATIVE) not in sys.path:
    sys.path.insert(0, str(_NATIVE))

import torch
import torch.distributed as dist


def _mark(path: Path, op: str, state: str, msg: str = ""):
    rec = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "pid": os.getpid(),
        "rank": int(os.environ.get("RANK", "-1")),
        "world": int(os.environ.get("WORLD_SIZE", "-1")),
        "op": op,
        "state": state,
        "msg": msg,
    }
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec) + "\n")
            f.flush()
            os.fsync(f.fileno())
    except Exception as e:
        print(f"mark_fail {e}", file=sys.stderr)


def main() -> int:
    repo_root = Path(os.environ.get("REPO_ROOT", _SCRIPT.parents[2]))
    log_dir = repo_root / "docs" / "model-native" / "reports" / "dcp_s6_logs"
    logp = log_dir / f"diag_flat_rank_{os.environ.get('RANK','x')}.jsonl"
    if dist.is_available() and not dist.is_initialized():
        dist.init_process_group(backend="gloo", init_method="env://")

    rank = dist.get_rank()
    world = dist.get_world_size()
    _mark(logp, "DIAG_ENTER", "START", f"rank={rank} world={world}")

    from atomic_native import dcp_experimental

    seed = 7
    pub_root = Path(tempfile.mkdtemp(prefix=f"diag_flat_pub_r{rank}_"))
    try:
        # Save phase (collective)
        _mark(logp, "SAVE_START", "START", str(pub_root))
        g = torch.Generator().manual_seed(seed + rank * 13)
        model = torch.nn.Linear(4, 3)
        with torch.no_grad():
            model.weight.add_(torch.randn(model.weight.shape, generator=g) * 0.01)
            model.bias.add_(torch.randn(model.bias.shape, generator=g) * 0.01)
        saved_sd = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        saved = dcp_experimental.write_dcp_staging_experimental(
            root_dir=str(pub_root / "staging"),
            model=model,
            optimizer=None,
            extra_state=None,
            publish_dir=str(pub_root / "published"),
        )
        _mark(logp, "SAVE_DONE", "PASS")
        dist.barrier()

        ppath = saved.get("published_path")
        if rank == 0:
            if not isinstance(ppath, str) or not ppath:
                _mark(logp, "NO_PPATH", "FAIL")
                dist.broadcast_object_list([None], src=0)
                return 2
            dist.broadcast_object_list([ppath], src=0)
        else:
            lst = [None]
            dist.broadcast_object_list(lst, src=0)
            ppath = lst[0]
        if not ppath:
            _mark(logp, "PPATH_EMPTY", "FAIL")
            return 2
        _mark(logp, "PPATH", "PASS", ppath)

        # Flat load: load into a CPU dict of same keys/shapes via template
        _mark(logp, "LOAD_FLAT_START", "START", ppath)
        flat_template = {k: torch.zeros_like(v) for k, v in saved_sd.items()}
        try:
            dcp_experimental.load_dcp_experimental_dir(
                path=ppath,
                state_dict_template={"model": flat_template},  # try nested as written? Or flat
                expected_world_size=world,
            )
            _mark(logp, "LOAD_FLAT_NESTED_CALL", "PASS")
        except Exception as e:
            _mark(logp, "LOAD_FLAT_NESTED_CALL", "FAIL", f"{type(e).__name__}:{e}")
            # Try alternative: some DCP versions expect the saved top-level keys; we saved state_dict under "model" key in write
            try:
                flat2 = {f"model.{k}": torch.zeros_like(v) for k, v in saved_sd.items()}
                # This path is unlikely; log and fail
                _mark(logp, "ALT_SKIP", "SKIP", "not attempted")
            except Exception:
                pass
            _mark(logp, "LOAD_FLAT_FAIL", "FAIL", traceback.format_exc()[:2000])
            return 1

        _mark(logp, "LOAD_FLAT_OK", "PASS")
        # basic parity
        maxd = 0.0
        for k in saved_sd:
            d = (saved_sd[k] - flat_template[k]).abs().max().item()
            maxd = max(maxd, float(d))
        _mark(logp, "PARITY", "PASS" if maxd < 1e-5 else "FAIL", f"maxd={maxd}")
        if maxd >= 1e-5:
            return 1
        return 0
    finally:
        try:
            shutil.rmtree(pub_root, ignore_errors=True)
        except Exception:
            pass
        try:
            if dist.is_initialized():
                dist.destroy_process_group()
        except Exception:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
