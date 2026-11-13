import os
import sys
import unittest
import tempfile
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.providers import PROVIDERS, build_onlinegpu_ssh_spec, provider_catalog
from atomic_native.launch import build_profile, run_preflight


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
        with self.assertRaisesRegex(ValueError, "onlinegpu_persistent_volume_mount_must_be_/mnt/vol"):
            build_onlinegpu_ssh_spec(**base, volume_mount="/")


    def test_production_preflight_requires_onlinegpu_marker_and_persistent_output(self):
        with tempfile.TemporaryDirectory() as directory:
            volume = os.path.join(directory, "volume")
            output = os.path.join(volume, "runs", "first")
            os.makedirs(output)
            with mock.patch.dict(os.environ, {
                "AXYRON_GPU_PROVIDER": "onlinegpu",
                "AXYRON_PERSISTENT_VOLUME": volume,
            }, clear=False):
                report = run_preflight(
                    build_profile("small_model"), provider="onlinegpu",
                    output_dir=output, cuda_available=True, torch_available=True,
                    gpu_memory_gib=16, free_disk_gib=100, deepspeed_available=False,
                    gpu_count=1,
                )
            checks = {item["id"]: item["status"] for item in report["checks"]}
            self.assertEqual(checks["onlinegpu_cuda"], "PASS")
            self.assertEqual(checks["onlinegpu_provider_marker"], "PASS")
            self.assertEqual(checks["onlinegpu_persistent_volume"], "PASS")

    def test_production_preflight_rejects_output_outside_persistent_volume(self):
        with tempfile.TemporaryDirectory() as directory:
            volume = os.path.join(directory, "volume")
            output = os.path.join(directory, "not-persistent", "run")
            os.makedirs(volume)
            os.makedirs(os.path.dirname(output))
            with mock.patch.dict(os.environ, {
                "AXYRON_GPU_PROVIDER": "onlinegpu",
                "AXYRON_PERSISTENT_VOLUME": volume,
            }, clear=False):
                report = run_preflight(
                    build_profile("small_model"), provider="onlinegpu",
                    output_dir=output, cuda_available=True, torch_available=True,
                    gpu_memory_gib=16, free_disk_gib=100, deepspeed_available=False,
                    gpu_count=1,
                )
            checks = {item["id"]: item["status"] for item in report["checks"]}
            self.assertEqual(checks["onlinegpu_persistent_volume"], "FAIL")


if __name__ == "__main__":
    unittest.main()
