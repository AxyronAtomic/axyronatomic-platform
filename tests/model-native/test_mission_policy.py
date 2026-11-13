import json
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native import providers
from atomic_native.launch import build_profile, run_preflight


class ExclusiveProviderPolicyTests(unittest.TestCase):
    def test_only_onlinegpu_is_exposed(self):
        self.assertEqual(providers.PROVIDERS, ("onlinegpu",))
        catalog = providers.provider_catalog()
        self.assertEqual(sorted(catalog["providers"]), ["onlinegpu"])
        self.assertEqual(catalog["exclusive_provider"], "onlinegpu")
        self.assertEqual(catalog["credentials_referenced_by_name_only"], ["SPOT_API_KEY", "HF_TOKEN"])
        self.assertFalse(hasattr(providers, "build_runpod_spec"))
        self.assertFalse(hasattr(providers, "build_generic_ssh_spec"))

    def test_non_onlinegpu_offer_is_rejected_without_fallback(self):
        requirement = providers.hardware_requirement("first_training_moe", gpu_memory_gib=16)
        selection = providers.select_offer(requirement, [
            providers.GPUOffer("runpod", "H100", 80, 1, hourly_price_usd=1.0),
        ])
        self.assertIsNone(selection["selected"])
        self.assertEqual(selection["reason"], "no_onlinegpu_offers_provided")
        self.assertEqual(len(selection["rejected_non_onlinegpu"]), 1)

    def test_preflight_fails_closed_for_alternative_provider(self):
        report = run_preflight(
            build_profile("first_training_moe"), provider="runpod",
            cuda_available=True, torch_available=True, gpu_memory_gib=16,
            free_disk_gib=100, deepspeed_available=False, gpu_count=1,
        )
        checks = {item["id"]: item["status"] for item in report["checks"]}
        self.assertEqual(checks["provider_policy"], "FAIL")
        self.assertEqual(report["status"], "FAIL")


class CanonicalConfigPolicyTests(unittest.TestCase):
    def test_single_canonical_real_training_config(self):
        configs = ROOT / "configs"
        self.assertFalse((configs / "training_axyron_first_training_v1_t4.json").exists())
        self.assertFalse((configs / "gpu-providers").exists())
        canonical = json.loads((configs / "training_axyron_first_real_training_v1.json").read_text())
        architecture = canonical["architecture"]["config"]
        self.assertEqual(architecture["vocab_size"], 8192)
        self.assertEqual(architecture["context_length"], 512)
        self.assertEqual(architecture["n_layers"], 12)
        profile = build_profile("first_training_moe")
        self.assertEqual(profile.config.vocab_size, 8192)
        self.assertEqual(profile.config.parameter_accounting()["total_parameters"], 108_040_704)


if __name__ == "__main__":
    unittest.main()
