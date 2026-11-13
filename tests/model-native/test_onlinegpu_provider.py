import json
import os
import sys
import unittest
import tempfile
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.providers import PROVIDERS, build_onlinegpu_ssh_spec, hardware_requirement, provider_catalog
from atomic_native.launch import build_profile, build_train_command, run_preflight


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

    def test_first_training_moe_profile_matches_authoritative_config(self):
        with open(os.path.join(ROOT, "configs", "training_axyron_first_real_training_v1.json"),
                  "r", encoding="utf-8") as handle:
            declared = json.load(handle)["architecture"]["config"]
        profile = build_profile("first_training_moe")
        config = profile.config.to_dict()
        for key in (
            "vocab_size", "context_length", "max_context_length", "n_layers",
            "d_model", "n_heads", "n_kv_heads", "d_ff", "position_encoding",
            "norm_type", "mlp_type", "tie_embeddings", "n_routed_experts",
            "n_shared_experts", "n_activated_experts", "seed", "init",
        ):
            self.assertEqual(config[key], declared[key], key)
        self.assertEqual(profile.precision, "bf16")
        self.assertEqual(profile.steps, 1_000)
        self.assertEqual(profile.preset_name, "first_training_moe")
        self.assertEqual(profile.config.parameter_accounting()["total_parameters"], 108_040_704)
        self.assertEqual(profile.config.parameter_accounting()["active_parameters_per_token"], 70_291_968)

    def test_first_training_command_learns_tokenizer_from_train_split(self):
        profile = build_profile("first_training_moe")
        command = build_train_command(
            profile, manifest_path="/mnt/vol/corpus/manifest.json",
            tokenizer_path="/mnt/vol/axyron-first-training/tokenizer/tokenizer.json",
            output_dir="/mnt/vol/runs/first",
        )
        self.assertIn("first_training_moe", command)
        self.assertIn("--tokenizer", command)
        self.assertIn("/mnt/vol/axyron-first-training/tokenizer/tokenizer.json", command)
        self.assertIn("--device", command)
        self.assertIn("1000", command)
        self.assertIn("512", command)

    def test_first_training_moe_hardware_requirement_is_estimated_not_fixed_80gib(self):
        requirement = hardware_requirement("first_training_moe", gpu_memory_gib=16)
        self.assertEqual(requirement.min_gpu_count, 1)
        self.assertLess(requirement.min_memory_gib_per_gpu, 16)
        self.assertEqual(requirement.precision, "bf16")
        self.assertIn("not a measured peak", " ".join(requirement.notes))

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

    def test_onlinegpu_preflight_blocks_when_vps_tokenizer_is_not_supplied(self):
        with tempfile.TemporaryDirectory() as directory:
            volume = os.path.join(directory, "volume")
            output = os.path.join(volume, "runs", "first")
            os.makedirs(volume)
            with mock.patch.dict(os.environ, {
                "AXYRON_GPU_PROVIDER": "onlinegpu",
                "AXYRON_PERSISTENT_VOLUME": volume,
            }, clear=False):
                report = run_preflight(
                    build_profile("first_training_moe"), provider="onlinegpu",
                    output_dir=output, cuda_available=True, torch_available=True,
                    gpu_memory_gib=16, free_disk_gib=100, deepspeed_available=False,
                    gpu_count=1, tokenizer_path=None,
                )
            checks = {item["id"]: item["status"] for item in report["checks"]}
            self.assertEqual(checks["tokenizer"], "BLOCKED")
    def test_onlinegpu_storage_preflight_probes_volume_before_run_directory_exists(self):
        with tempfile.TemporaryDirectory() as directory:
            volume = os.path.join(directory, "volume")
            output = os.path.join(volume, "runs", "not-created-yet")
            os.makedirs(volume)
            with mock.patch.dict(os.environ, {
                "AXYRON_GPU_PROVIDER": "onlinegpu",
                "AXYRON_PERSISTENT_VOLUME": volume,
            }, clear=False):
                report = run_preflight(
                    build_profile("first_training_moe"), provider="onlinegpu",
                    output_dir=output, cuda_available=True, torch_available=True,
                    gpu_memory_gib=16, free_disk_gib=None, deepspeed_available=False,
                    gpu_count=1,
                )
            checks = {item["id"]: item["status"] for item in report["checks"]}
            self.assertIn(checks["storage"], ("PASS", "FAIL"))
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
