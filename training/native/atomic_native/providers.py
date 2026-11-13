"""OnlineGPU-only provider planning layer (no API calls, no spend).

The first real training workload runs on OnlineGPU. This module describes the
hardware requirement and a manually provisioned SSH instance. It does not
contact any provider, create resources, read credentials, or incur cost.
Credentials are referenced by environment-variable name only.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, asdict
from typing import Any

from .scaling import get_preset, estimate_preset_resources, static_memory_gib

PROVIDERS = ("onlinegpu",)
ONLINEGPU_PROVIDER = "onlinegpu"
SECRET_ENV_NAMES = ("SPOT_API_KEY", "HF_TOKEN")


@dataclass(frozen=True)
class GPUOffer:
    provider: str
    gpu_type: str
    memory_gib: float
    gpu_count: int = 1
    interconnect: str = "unknown"
    hourly_price_usd: float | None = None
    available: bool | None = None
    region: str | None = None
    price_source: str = "not_provided"
    notes: tuple[str, ...] = ()

    def to_dict(self) -> dict:
        payload = asdict(self)
        payload["notes"] = list(self.notes)
        return payload


@dataclass(frozen=True)
class HardwareRequirement:
    preset: str
    min_memory_gib_per_gpu: float
    min_gpu_count: int
    recommended_gpu_count: int
    interconnect: str
    min_host_ram_gib: float
    storage_gib: float
    precision: str
    distributed_strategy: str
    notes: tuple[str, ...] = ()

    def to_dict(self) -> dict:
        payload = asdict(self)
        payload["notes"] = list(self.notes)
        return payload


def _round_up(value: float, step: float) -> float:
    return math.ceil(value / step) * step


def hardware_requirement(preset_name: str, *, gpu_memory_gib: float = 16.0,
                         safety_margin: float = 0.1) -> HardwareRequirement:
    """Estimate per-GPU memory against a reference GPU capacity.

    The returned values are planning estimates, not measurements or quotes.
    """
    if not isinstance(gpu_memory_gib, (int, float)) or isinstance(gpu_memory_gib, bool) or gpu_memory_gib <= 0:
        raise ValueError("gpu_memory_gib_must_be_positive")
    if not isinstance(safety_margin, (int, float)) or isinstance(safety_margin, bool) or not 0 <= safety_margin < 1:
        raise ValueError("invalid_safety_margin")
    preset = get_preset(preset_name)
    static = static_memory_gib(preset.realized_parameters, preset.precision)
    minimum = max(1, math.ceil(
        static["static_total_gib"] * (1.0 + safety_margin) ** 2 / float(gpu_memory_gib)
    ))
    sharding = "fsdp" if minimum > 1 else "none"
    estimate = estimate_preset_resources(
        preset_name, gpu_count=minimum, gpu_memory_gib=float(gpu_memory_gib),
        grad_checkpointing=True, precision=preset.precision,
        sharding=sharding, safety_margin=safety_margin,
    )
    required_per_gpu = float(estimate["required_per_gpu_with_margin_gib"])
    recommended = minimum
    if preset_name in ("70B", "120B", "250B"):
        recommended = max(minimum, 8)
    interconnect = "nvlink_or_infiniband" if recommended > 1 else "not_required"
    checkpoint_gib = static["fp32_weights_grads_adamw_gib"]
    return HardwareRequirement(
        preset=preset_name,
        min_memory_gib_per_gpu=required_per_gpu,
        min_gpu_count=minimum,
        recommended_gpu_count=recommended,
        interconnect=interconnect,
        min_host_ram_gib=_round_up(max(16.0, checkpoint_gib * 2), 16),
        storage_gib=_round_up(max(50.0, checkpoint_gib * 4), 50),
        precision=preset.precision,
        distributed_strategy=preset.distribution_strategy,
        notes=(
            "Per-GPU memory is a static + activation estimate with safety margin, not a measured peak.",
            "GPU count uses the reference capacity supplied to the estimator; verify exact hardware before launch.",
            "Estimates are planning proxies, not OnlineGPU quotations.",
            "250B remains locked until acceptance evidence exists.",
        ),
    )


def select_offer(requirement: HardwareRequirement, offers: list[GPUOffer]) -> dict:
    """Choose the cheapest sufficient OnlineGPU offer; never invents prices."""
    if not offers:
        return {"selected": None, "reason": "no_offers_provided"}
    rejected = [offer.to_dict() for offer in offers if offer.provider != ONLINEGPU_PROVIDER]
    eligible = [offer for offer in offers if offer.provider == ONLINEGPU_PROVIDER]
    sufficient = [
        offer for offer in eligible
        if offer.memory_gib >= requirement.min_memory_gib_per_gpu
        and offer.gpu_count >= requirement.min_gpu_count
        and (offer.available is not False)
    ]
    if not sufficient:
        return {
            "selected": None,
            "reason": "no_onlinegpu_offer_meets_requirement" if eligible else "no_onlinegpu_offers_provided",
            "rejected_non_onlinegpu": rejected,
        }
    priced = [offer for offer in sufficient if offer.hourly_price_usd is not None]
    if priced:
        chosen = min(priced, key=lambda offer: (offer.hourly_price_usd, offer.gpu_type))
        reason = "cheapest_sufficient_onlinegpu_offer_with_user_supplied_price"
    else:
        chosen = sufficient[0]
        reason = "first_sufficient_onlinegpu_offer_no_prices_supplied"
    return {
        "selected": chosen.to_dict(),
        "reason": reason,
        "candidates": [offer.to_dict() for offer in sufficient],
        "rejected_non_onlinegpu": rejected,
    }


def estimate_cost(hourly_price_usd_per_gpu: float | None, gpu_count: int, hours: float) -> dict:
    if hourly_price_usd_per_gpu is None:
        return {
            "estimated_cost_usd": None,
            "reason": "no_verified_price_supplied",
            "note": "Do not invent OnlineGPU prices; supply a quoted hourly rate.",
        }
    if hourly_price_usd_per_gpu < 0 or gpu_count < 1 or hours < 0:
        raise ValueError("invalid_cost_inputs")
    return {
        "estimated_cost_usd": float(hourly_price_usd_per_gpu) * int(gpu_count) * float(hours),
        "hourly_price_usd_per_gpu": float(hourly_price_usd_per_gpu),
        "gpu_count": int(gpu_count),
        "hours": float(hours),
        "price_source": "user_supplied",
    }


def build_onlinegpu_ssh_spec(*, preset_name: str, image: str, command: list[str] | str,
                             host: str, remote_dir: str, gpu_type: str,
                             gpu_memory_gib: float, gpu_count: int = 1,
                             region: str | None = None, tier: str = "ondemand",
                             volume_mount: str = "/mnt/vol") -> dict:
    """Describe a manually provisioned OnlineGPU instance; never calls its API."""
    get_preset(preset_name)
    if isinstance(command, str):
        command = [command]
    if not host or not remote_dir:
        raise ValueError("ssh_host_and_remote_dir_required")
    if tier not in ("ondemand", "spot"):
        raise ValueError("invalid_onlinegpu_tier")
    if (not gpu_type or gpu_memory_gib <= 0 or not math.isfinite(float(gpu_memory_gib))
            or not isinstance(gpu_count, int) or isinstance(gpu_count, bool) or gpu_count < 1):
        raise ValueError("invalid_onlinegpu_gpu_spec")
    if volume_mount != "/mnt/vol":
        raise ValueError("onlinegpu_persistent_volume_mount_must_be_/mnt/vol")
    return {
        "provider": ONLINEGPU_PROVIDER,
        "api_integration": "manual_console_and_ssh_no_api_calls",
        "preset": preset_name,
        "host": host,
        "remote_dir": remote_dir,
        "image": image,
        "gpu_type": gpu_type,
        "gpu_memory_gib": float(gpu_memory_gib),
        "gpu_count": int(gpu_count),
        "region": region,
        "billing_tier": tier,
        "initial_training_tier": "ondemand",
        "persistent_volume_mount": volume_mount,
        "checkpoint_policy": "write_only_to_persistent_volume_not_ephemeral_nvme",
        "spot_reclaim_notice_seconds": 120 if tier == "spot" else None,
        "command": list(command),
        "checkpoint_transfer": "write only to /mnt/vol; verify SHA-256 after any transfer",
        "secret_handling": "SSH key managed by OnlineGPU account; optional SPOT_API_KEY is not read by this module.",
        "spend": "no_instance_created_no_api_call_no_cost",
    }


def provider_catalog() -> dict:
    return {
        "format": "atomic-gpu-provider-catalog-v2",
        "providers": {
            "onlinegpu": {
                "kind": "managed_gpu_cloud",
                "api_integration": "manual_console_and_ssh_no_api_calls",
                "optional_cli_credential_env": "SPOT_API_KEY",
                "persistent_storage": "provider_volume_mounted_at_/mnt/vol",
                "initial_training_tier": "ondemand",
                "spot_reclaim_notice_seconds": 120,
                "notes": [
                    "Exclusive provider for the first real training workload.",
                    "API access is account-enabled separately; this module does not call the API.",
                    "Provision manually in the console, connect over SSH, and keep checkpoints on the persistent volume.",
                    "RunPod, Modal, generic SSH rental, local and other GPU providers are not authorized.",
                ],
            },
        },
        "exclusive_provider": ONLINEGPU_PROVIDER,
        "credentials_referenced_by_name_only": list(SECRET_ENV_NAMES),
        "no_spend": True,
        "no_api_calls": True,
    }


def write_provider_plan(path: str, plan: dict) -> str:
    import os
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(plan, handle, indent=2, sort_keys=True)
    return path
