"""Fail-closed authorization gate for real training execution.

The gate is deliberately independent of pre-flight: a healthy machine is not a
training authorization. Real profiles require an explicit owner reference, a
confirmed window on or after 2026-12-01, and a bounded cost inside the approved
budget. ``smoke_test`` remains available for local verification.
"""
from __future__ import annotations

from datetime import date, datetime, timezone

MIN_TRAINING_DATE = date(2026, 12, 1)
GATE_FORMAT = "atomic-training-execution-gate-v1"
GENERIC_REFERENCES = {"approved", "authorized", "yes", "true", "ok", "none", "test"}


def _positive_number(value) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and value > 0
    )


def evaluate_training_gate(*, profile_name: str, authorization_reference: str | None,
                           confirmed_window: str | None, budget_approved_usd: float | None,
                           gpu_hourly_cost: float | None, max_wall_clock_seconds: float | None,
                           world_size: int = 1, today: date | None = None) -> dict:
    """Return PASS only when every real-training authorization condition holds."""
    current_date = today or datetime.now(timezone.utc).date()
    report = {
        "format": GATE_FORMAT,
        "profile": profile_name,
        "minimum_training_date": MIN_TRAINING_DATE.isoformat(),
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "authorization_reference": authorization_reference,
        "confirmed_training_window": confirmed_window,
        "budget_approved_usd": budget_approved_usd,
        "gpu_hourly_cost": gpu_hourly_cost,
        "max_wall_clock_seconds": max_wall_clock_seconds,
        "world_size": int(world_size),
        "estimated_max_cost_usd": None,
    }
    if profile_name == "smoke_test":
        report.update({
            "status": "PASS",
            "exempt": True,
            "blockers": [],
            "detail": "smoke_test is a local verification profile and does not authorize real training",
        })
        return report

    blockers: list[str] = []
    reference = authorization_reference.strip() if isinstance(authorization_reference, str) else ""
    if len(reference) < 8 or reference.lower() in GENERIC_REFERENCES:
        blockers.append("authorization_reference_missing_or_generic")

    window = None
    if not isinstance(confirmed_window, str) or not confirmed_window.strip():
        blockers.append("training_window_confirmation_missing")
    else:
        try:
            window = date.fromisoformat(confirmed_window.strip())
        except ValueError:
            blockers.append("training_window_invalid_iso_date")
        else:
            if window < MIN_TRAINING_DATE:
                blockers.append("training_window_before_2026_12_01")
            if window > current_date:
                blockers.append("training_window_not_yet_open")
            report["confirmed_training_window"] = window.isoformat()

    if not _positive_number(budget_approved_usd):
        blockers.append("budget_approved_usd_missing_or_invalid")

    if not _positive_number(gpu_hourly_cost) or not _positive_number(max_wall_clock_seconds):
        blockers.append("budget_cost_bound_missing")
    else:
        estimated = (
            float(gpu_hourly_cost)
            * max(1, int(world_size))
            * float(max_wall_clock_seconds)
            / 3600.0
        )
        report["estimated_max_cost_usd"] = round(estimated, 6)
        if _positive_number(budget_approved_usd) and estimated > float(budget_approved_usd):
            blockers.append("estimated_cost_exceeds_approved_budget")

    report["status"] = "PASS" if not blockers else "BLOCKED"
    report["exempt"] = False
    report["blockers"] = sorted(set(blockers))
    report["detail"] = (
        "real training authorization verified"
        if not blockers
        else "real training authorization is incomplete or outside the approved window"
    )
    return report
