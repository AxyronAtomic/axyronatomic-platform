"""Fail-closed authorization gate for real training execution.

The gate is deliberately independent of pre-flight: a healthy machine is not a
training authorization. Real profiles require an explicit owner reference and
a bounded cost inside the approved budget. No profile, including ``smoke_test``,
is exempt from authorization. Test fixtures may exercise pure functions, but
the CLI never turns a smoke profile into an authorized training run.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone

GATE_FORMAT = "atomic-training-execution-gate-v1"
MAX_GPU_BUDGET_USD = 25.0
GENERIC_REFERENCES = {"approved", "authorized", "yes", "true", "ok", "none", "test"}


def _positive_number(value) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value > 0
    )


def _non_negative_number(value) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value >= 0
    )


def evaluate_training_gate(*, profile_name: str, authorization_reference: str | None,
                           budget_approved_usd: float | None, gpu_hourly_cost: float | None,
                           max_wall_clock_seconds: float | None, world_size: int = 1) -> dict:
    """Return PASS only when owner authorization and a bounded budget are valid."""
    report = {
        "format": GATE_FORMAT,
        "profile": profile_name,
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "authorization_reference": authorization_reference,
        "budget_approved_usd": budget_approved_usd,
        "gpu_hourly_cost": gpu_hourly_cost,
        "max_wall_clock_seconds": max_wall_clock_seconds,
        "world_size": int(world_size),
        "estimated_max_cost_usd": None,
    }
    blockers: list[str] = []
    reference = authorization_reference.strip() if isinstance(authorization_reference, str) else ""
    if len(reference) < 8 or reference.lower() in GENERIC_REFERENCES:
        blockers.append("authorization_reference_missing_or_generic")

    if not _positive_number(budget_approved_usd):
        blockers.append("budget_approved_usd_missing_or_invalid")
    elif float(budget_approved_usd) > MAX_GPU_BUDGET_USD:
        blockers.append("approved_budget_exceeds_project_cap_25_usd")

    if (not _non_negative_number(gpu_hourly_cost)
            or not _positive_number(max_wall_clock_seconds)):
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

    if profile_name == "smoke_test":
        blockers.append("smoke_test_profile_is_not_an_authorized_training_profile")
    report["status"] = "PASS" if not blockers else "BLOCKED"
    report["exempt"] = False
    report["blockers"] = sorted(set(blockers))
    report["detail"] = (
        "real training authorization verified"
        if not blockers
        else "real training authorization is incomplete or outside the approved budget"
    )
    return report
