import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.providers import PROVIDERS, build_onlinegpu_ssh_spec, provider_catalog


class OnlineGPUProviderPlanTests(unittest.TestCase):
    def test_onlinegpu_is_registered_without_api_or_spend(self):
        self.assertIn("onlinegpu", PROVIDERS)
        catalog = provider_catalog()
        onlinegpu = catalog["providers"]["onlinegpu"]
        self.assertEqual(onlinegpu["api_integration"], "manual_console_and_ssh_no_api_calls")
        self.assertEqual(onlinegpu["initial_training_tier"], "ondemand")
        self.assertTrue(catalog["no_spend"])
        self.assertTrue(catalog["no_api_calls"])

    def test_onlinegpu_spec_uses_persistent_volume_and_ondemand_by_default(self):
        spec = build_onlinegpu_ssh_spec(
            preset_name="small_model",
            image="axyron-native:verified",
            command=["python", "-m", "atomic_native.train_cli"],
            host="gpu.example.invalid",
            remote_dir="/mnt/vol/axyron",
            gpu_type="RTX A4000",
            gpu_memory_gib=16,
        )
        self.assertEqual(spec["provider"], "onlinegpu")
        self.assertEqual(spec["billing_tier"], "ondemand")
        self.assertEqual(spec["persistent_volume_mount"], "/mnt/vol")
        self.assertEqual(spec["checkpoint_policy"], "write_only_to_persistent_volume_not_ephemeral_nvme")
        self.assertEqual(spec["api_integration"], "manual_console_and_ssh_no_api_calls")
        self.assertEqual(spec["spend"], "no_instance_created_no_api_call_no_cost")

    def test_onlinegpu_rejects_unknown_tier_and_invalid_mount(self):
        base = dict(
            preset_name="small_model", image="axyron-native:verified",
            command=["true"], host="gpu.example.invalid",
            remote_dir="/mnt/vol/axyron", gpu_type="RTX A4000",
            gpu_memory_gib=16,
        )
        with self.assertRaisesRegex(ValueError, "invalid_onlinegpu_tier"):
            build_onlinegpu_ssh_spec(**base, tier="reserved")
        with self.assertRaisesRegex(ValueError, "onlinegpu_persistent_volume_mount_must_be_absolute_subpath"):
            build_onlinegpu_ssh_spec(**base, volume_mount="/")


if __name__ == "__main__":
    unittest.main()
