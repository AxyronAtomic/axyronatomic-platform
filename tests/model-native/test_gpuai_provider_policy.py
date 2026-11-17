from __future__ import annotations

import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.providers import GPUAI_PROVIDER, PROVIDERS, provider_catalog
from atomic_native.train_cli import _parser


def test_gpuai_is_the_only_configured_provider():
    assert GPUAI_PROVIDER == "gpuai"
    assert PROVIDERS == ("gpuai",)


def test_provider_catalog_does_not_claim_unverified_capabilities():
    catalog = provider_catalog()
    entry = catalog["providers"]["gpuai"]
    assert catalog["exclusive_provider"] == "gpuai"
    assert entry["kind"] == "gpu_provider_selected_capabilities_unverified"
    assert entry["persistent_storage"] == "UNVERIFIED_REQUIRES_PROVIDER_CONFIRMATION"
    assert entry["initial_training_tier"] == "UNVERIFIED_NOT_SELECTED"
    assert catalog["no_spend"] is True
    assert catalog["no_api_calls"] is True


def test_train_cli_accepts_gpuai_and_rejects_unknown_provider():
    parser = _parser()
    args = parser.parse_args(["--profile", "first_training_moe", "--manifest", "manifest.json"])
    assert args.provider == "gpuai"
    try:
        parser.parse_args([
            "--profile", "first_training_moe", "--manifest", "manifest.json",
            "--provider", "othercloud",
        ])
    except SystemExit as exc:
        assert exc.code == 2
    else:
        raise AssertionError("non-GPU.ai provider must be rejected")
