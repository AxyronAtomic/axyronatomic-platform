"""Budget tracking and preventive stop controls for staged 30B training.

Local/accounting-only. Cost figures are estimates from operator-supplied rates
and measured wall time; provider metering/billing granularity may lag or differ,
so callers must stop preventively below caps. No provider billing API access,
no spend actions.

IMPORTANT (billing units not assumed): GPU.ai billing unit/granularity is NOT
verified here. `gpu_hourly_cost_usd` is an operator-supplied estimate and
`cost_pricing_unit` must state how it is interpreted (e.g. per_gpu_hour or
per_instance_hour). When unit is per-instance-hour, set world_size=1 for the
instance cost term (or provide an equivalent instance rate). Estimates are
conservative only if the supplied rate/unit and margin are conservative.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import tempfile
import time
import uuid
from dataclasses import dataclass, asdict, field
from datetime import datetime, timezone
from typing import Any


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _valid_money(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value >= 0
    )


@dataclass
class BudgetState:
    session_budget_usd: float | None = None
    project_budget_usd: float | None = None
    project_accumulated_spent_usd: float = 0.0
    accumulated_project_spent_usd_before_session: float | None = None
    # Operator-supplied rate estimate; GPU.ai billing unit not assumed/verified.
    gpu_hourly_cost_usd: float | None = None
    # How gpu_hourly_cost_usd is interpreted: "per_gpu_hour" | "per_instance_hour" | "unknown_unverified"
    cost_pricing_unit: str = "unknown_unverified"
    # Number of billed units (GPUs or instances) depending on cost_pricing_unit.
    billed_unit_count: int | None = None
    world_size: int = 1
    preventive_margin_ratio: float = 0.10
    preventive_margin_usd: float = 0.05
    # runtime/session accounting
    estimated_spent_usd: float = 0.0
    session_spent_usd_estimated: float = 0.0
    session_gpu_hours_estimated: float = 0.0
    session_wall_seconds: float = 0.0
    steps_completed: int = 0
    tokens_processed: int = 0
    session_steps: int = 0
    session_tokens: int = 0
    last_step: int = 0
    status: str = "running"
    stop_reason: str | None = None
    session_id: str | None = None
    authorization_reference: str | None = None
    started_at: str | None = None
    updated_at: str | None = None
    stopped_at: str | None = None
    initial_checkpoint: str | None = None
    final_checkpoint: str | None = None
    # Idempotency/double-counting prevention across retries/sessions
    session_committed: bool = False
    committed_session_spent_usd: float = 0.0

    def __post_init__(self):
        # normalize aliases
        if self.accumulated_project_spent_usd_before_session is not None:
            try:
                self.project_accumulated_spent_usd = float(self.accumulated_project_spent_usd_before_session)
            except Exception:
                pass
        if self.accumulated_project_spent_usd_before_session is None:
            self.accumulated_project_spent_usd_before_session = float(self.project_accumulated_spent_usd or 0.0)
        # keep mirrors consistent
        if self.estimated_spent_usd and not self.session_spent_usd_estimated:
            self.session_spent_usd_estimated = self.estimated_spent_usd
        if not self.session_id:
            self.session_id = uuid.uuid4().hex
        self.validate()

    def validate(self) -> None:
        for name in (
            "session_budget_usd",
            "project_budget_usd",
            "project_accumulated_spent_usd",
            "accumulated_project_spent_usd_before_session",
            "gpu_hourly_cost_usd",
            "preventive_margin_ratio",
            "preventive_margin_usd",
            "estimated_spent_usd",
            "session_spent_usd_estimated",
            "session_gpu_hours_estimated",
            "session_wall_seconds",
            "committed_session_spent_usd",
        ):
            value = getattr(self, name)
            if value is not None and not _valid_money(value):
                raise ValueError(f"invalid_budget_state_{name}")
        for name in ("world_size", "billed_unit_count"):
            value = getattr(self, name)
            if value is not None and (
                    isinstance(value, bool) or not isinstance(value, int) or value < 1):
                raise ValueError(f"invalid_budget_state_{name}")

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        spent = float(self.estimated_spent_usd or self.session_spent_usd_estimated or 0.0)
        d["estimated_spent_usd"] = spent
        d["session_spent_usd_estimated"] = spent
        base = float(self.accumulated_project_spent_usd_before_session or self.project_accumulated_spent_usd or 0.0)
        d["project_accumulated_spent_usd_before_session"] = base
        d["project_spent_usd_estimated_total"] = base + spent
        d["steps_completed"] = int(self.steps_completed or self.session_steps or 0)
        d["tokens_processed"] = int(self.tokens_processed or self.session_tokens or 0)
        billed = int(self.billed_unit_count if self.billed_unit_count is not None else max(1, int(self.world_size or 1)))
        d["billing_units_assumed"] = billed
        d["cost_estimate_formula"] = "estimated_spent_usd = (session_wall_seconds/3600) * gpu_hourly_cost_usd * billing_units_assumed"
        d["cost_estimate_note"] = "Operator-supplied estimate only; GPU.ai unit/granularity/metering delay not verified."
        return d


class BudgetController:
    def __init__(self, output_dir: str, state: BudgetState, ledger_path: str | None = None):
        self.output_dir = output_dir
        self.state = state
        self.ledger_path = ledger_path or os.path.join(output_dir, "budget_ledger.jsonl")
        self.state_path = os.path.join(output_dir, "budget_session_state.json")
        self._start_mono = time.monotonic()
        self.state.validate()
        if self.state.started_at is None:
            self.state.started_at = utc_now()
        # Recover persisted session state for same session_id to avoid reset/double-write confusion.
        try:
            if os.path.exists(self.state_path):
                with open(self.state_path, "r", encoding="utf-8") as f:
                    prev = json.load(f)
                if isinstance(prev, dict) and prev.get("session_id") == self.state.session_id:
                    # preserve committed/idempotency markers
                    self.state.session_committed = bool(prev.get("session_committed", self.state.session_committed))
                    self.state.committed_session_spent_usd = float(prev.get("committed_session_spent_usd", self.state.committed_session_spent_usd) or 0.0)
                    if prev.get("started_at"):
                        self.state.started_at = prev.get("started_at")
        except Exception:
            pass
        self.state.validate()
        self.persist()

    def _atomic_write_json(self, path: str, payload: dict) -> None:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".budget-", dir=os.path.dirname(path) or ".")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2, sort_keys=True)
                f.write("\n")
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            try:
                if os.path.exists(tmp):
                    os.unlink(tmp)
            except Exception:
                pass

    def persist(self) -> None:
        self.state.updated_at = utc_now()
        self._atomic_write_json(self.state_path, self.state.to_dict())

    def append_ledger(self, rec_or_event, **extra: Any) -> None:
        os.makedirs(os.path.dirname(self.ledger_path) or ".", exist_ok=True)
        if isinstance(rec_or_event, dict):
            rec = dict(rec_or_event)
            rec.setdefault("timestamp", utc_now())
            rec.setdefault("session_id", self.state.session_id)
            rec.setdefault("state", self.state.to_dict())
            event = rec.get("event", "event")
        else:
            event = rec_or_event
            rec = {
                "timestamp": utc_now(),
                "event": event,
                "session_id": self.state.session_id,
                **extra,
                "state": self.state.to_dict(),
            }
        # Stable idempotency key for session-end/commit style events to aid
        # double-counting prevention during ledger aggregation/retries.
        if "event_id" not in rec:
            basis = f"{self.state.session_id}|{event}|{rec.get('status','')}|{rec.get('step','')}|{rec.get('estimated_spent_usd', self.state.estimated_spent_usd)}"
            rec["event_id"] = hashlib.sha256(basis.encode("utf-8")).hexdigest()[:24]
        line = json.dumps(rec, sort_keys=True) + "\n"
        # Best-effort local inter-process append safety. This is NOT a distributed
        # multi-node lock and NOT a guarantee on filesystems without reliable locks.
        lock_path = self.ledger_path + ".lock"
        try:
            import fcntl
            with open(lock_path, "a+", encoding="utf-8") as lf:
                fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
                with open(self.ledger_path, "a", encoding="utf-8") as f:
                    f.write(line)
                    f.flush()
                    os.fsync(f.fileno())
                try:
                    dfd = os.open(os.path.dirname(self.ledger_path) or ".", os.O_RDONLY)
                    try:
                        os.fsync(dfd)
                    finally:
                        os.close(dfd)
                except Exception:
                    pass
                fcntl.flock(lf.fileno(), fcntl.LOCK_UN)
        except Exception:
            with open(self.ledger_path, "a", encoding="utf-8") as f:
                f.write(line)
                f.flush()
                os.fsync(f.fileno())

    def estimate_cost_usd(self, elapsed_seconds: float | None = None) -> float:
        if elapsed_seconds is None:
            elapsed_seconds = max(0.0, time.monotonic() - self._start_mono)
        if not _valid_money(elapsed_seconds):
            raise ValueError("invalid_budget_elapsed_seconds")
        self.state.session_wall_seconds = float(elapsed_seconds)
        if self.state.gpu_hourly_cost_usd is None:
            est = float(self.state.estimated_spent_usd or 0.0)
        else:
            billed = int(self.state.billed_unit_count if self.state.billed_unit_count is not None else max(1, int(self.state.world_size or 1)))
            unit_hours = (float(elapsed_seconds) / 3600.0) * max(1, billed)
            self.state.session_gpu_hours_estimated = unit_hours
            est = unit_hours * float(self.state.gpu_hourly_cost_usd)
        if not math.isfinite(est) or est < 0:
            raise ValueError("invalid_budget_estimated_spend")
        self.state.estimated_spent_usd = float(est)
        self.state.session_spent_usd_estimated = float(est)
        return float(est)

    def update(self, *, steps: int | None = None, tokens: int | None = None, elapsed_seconds: float | None = None) -> BudgetState:
        if steps is not None:
            self.state.steps_completed = int(steps)
            self.state.session_steps = int(steps)
        if tokens is not None:
            self.state.tokens_processed = int(tokens)
            self.state.session_tokens = int(tokens)
        self.estimate_cost_usd(elapsed_seconds)
        self.persist()
        return self.state

    def preventive_limit_usd(self, cap: float | None) -> float | None:
        if cap is None:
            return None
        cap = float(cap)
        margin = max(float(self.state.preventive_margin_usd or 0.0), cap * float(self.state.preventive_margin_ratio or 0.0))
        return max(0.0, cap - margin)

    def should_stop(self, estimated_session_spent_usd: float | None = None) -> tuple[bool, list[str]]:
        if estimated_session_spent_usd is not None:
            if not _valid_money(estimated_session_spent_usd):
                raise ValueError("invalid_budget_estimated_spend")
            self.state.estimated_spent_usd = float(estimated_session_spent_usd)
            self.state.session_spent_usd_estimated = float(estimated_session_spent_usd)
        reasons: list[str] = []
        spent = float(self.state.estimated_spent_usd or self.state.session_spent_usd_estimated or 0.0)
        session_limit = self.preventive_limit_usd(self.state.session_budget_usd)
        if session_limit is not None and spent >= session_limit:
            reasons.append("session_budget_preventive_limit_reached")
        project_limit = self.preventive_limit_usd(self.state.project_budget_usd)
        base = float(self.state.accumulated_project_spent_usd_before_session or self.state.project_accumulated_spent_usd or 0.0)
        projected_project = base + spent
        if project_limit is not None and projected_project >= project_limit:
            reasons.append("project_budget_preventive_limit_reached")
        return (len(reasons) > 0, reasons)

    def record_stop(self, estimated_spent_usd: float | None = None, reason: str | None = None,
                    step: int | None = None, tokens: int | None = None, status: str = "stopped_preventive") -> None:
        if estimated_spent_usd is not None:
            if not _valid_money(estimated_spent_usd):
                raise ValueError("invalid_budget_estimated_spend")
            self.state.estimated_spent_usd = float(estimated_spent_usd)
            self.state.session_spent_usd_estimated = float(estimated_spent_usd)
        if step is not None:
            self.state.last_step = int(step)
        if tokens is not None:
            self.state.tokens_processed = int(tokens)
        self.state.status = status
        self.state.stop_reason = reason
        self.state.stopped_at = utc_now()
        self.persist()
        self.append_ledger({"event": "session_stopped", "reason": reason, "status": status})

    def commit_session_final(self, estimated_spent_usd: float | None = None, status: str = "completed", step: int | None = None) -> bool:
        """Idempotently mark session accounting as committed. Returns True if newly committed."""
        if estimated_spent_usd is not None:
            if not _valid_money(estimated_spent_usd):
                raise ValueError("invalid_budget_estimated_spend")
            self.state.estimated_spent_usd = float(estimated_spent_usd)
            self.state.session_spent_usd_estimated = float(estimated_spent_usd)
        if step is not None:
            self.state.last_step = int(step)
        if self.state.session_committed:
            self.persist()
            return False
        self.state.session_committed = True
        self.state.committed_session_spent_usd = float(self.state.estimated_spent_usd or self.state.session_spent_usd_estimated or 0.0)
        self.state.status = status
        if status in ("completed", "interrupted", "stopped_preventive"):
            self.state.stopped_at = self.state.stopped_at or utc_now()
        self.persist()
        self.append_ledger({"event": "session_committed", "status": status, "step": self.state.last_step,
                            "estimated_spent_usd": self.state.committed_session_spent_usd,
                            "project_accumulated_spent_usd_before_session": self.state.accumulated_project_spent_usd_before_session})
        return True

    def mark_stopped(self, reason: str, status: str = "stopped_preventive") -> None:
        self.record_stop(reason=reason, status=status)

    def summary(self) -> dict[str, Any]:
        return self.state.to_dict()

    def snapshot(self) -> dict[str, Any]:
        return self.state.to_dict()


def load_project_accumulated_spent(ledger_path: str) -> float:
    """Compute project accumulated spend from ledger with idempotent session accounting.

    Prefers committed session records (session_committed/session_end) and de-duplicates
    by session_id+event_id to reduce double-counting from retries. Falls back to max
    observed project_spent_usd_estimated_total for compatibility. Multi-node shared
    ledger consistency is not guaranteed by local file locks.
    """
    if not ledger_path or not os.path.exists(ledger_path):
        return 0.0
    total_max = 0.0
    committed_by_session: dict[str, float] = {}
    seen_event_ids: set[str] = set()
    try:
        with open(ledger_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except Exception:
                    continue
                if not isinstance(rec, dict):
                    continue
                eid = rec.get("event_id")
                if isinstance(eid, str) and eid:
                    if eid in seen_event_ids:
                        continue
                    seen_event_ids.add(eid)
                state = rec.get("state") or {}
                proj = state.get("project_spent_usd_estimated_total")
                if isinstance(proj, (int, float)):
                    total_max = max(total_max, float(proj))
                event = rec.get("event")
                sid = rec.get("session_id") or state.get("session_id") or "__unknown__"
                if event in ("session_committed", "session_end"):
                    spent = rec.get("estimated_spent_usd", state.get("estimated_spent_usd", state.get("session_spent_usd_estimated", 0.0)))
                    try:
                        spent_f = float(spent or 0.0)
                    except Exception:
                        spent_f = 0.0
                    # keep max per session to be idempotent across duplicate non-idem lines
                    prev = committed_by_session.get(str(sid), 0.0)
                    committed_by_session[str(sid)] = max(prev, spent_f)
                # compatibility: older ledgers may store totals only
                proj2 = state.get("project_accumulated_spent_usd")
                if event == "session_end" and isinstance(proj2, (int, float)):
                    total_max = max(total_max, float(proj2))
    except Exception:
        return total_max
    if committed_by_session:
        # committed spend is per-session delta; project total approximation is max(total_max, sum unique committed)
        summed = sum(committed_by_session.values())
        return max(total_max, summed)
    return total_max
