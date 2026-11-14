"""GPU.ai-only provider planning tests; legacy OnlineGPU assumptions are forbidden."""
import json
import os
import sys
import tempfile
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.providers import GPUAI_PROVIDER, PROVIDERS, build_gpuai_ssh_spec, hardware_requirement, provider_catalog
from atomic_native.launch import build_profile, build_train_command, run_preflight


def test_gpuai_is_the_only_registered_provider_and_has_no_verified_capabilities():
    assert PROVIDERS == ("gpuai",)
    assert GPUAI_PROVIDER == "gpuai"
    catalog = provider_catalog()
    assert catalog["exclusive_provider"] == "gpuai"
    assert catalog["providers"]["gpuai"]["provider_capabilities_verified"] is False
    assert catalog["no_spend"] is True and catalog["no_api_calls"] is True


def test_gpuai_ssh_spec_is_manual_unverified_and_never_provisions():
    spec = build_gpuai_ssh_spec(
        preset_name="small_model", image="axyron-native:verified",
        command=["python", "-m", "atomic_native.train_cli"],
        host="gpu.example.invalid", remote_dir="/mnt/vol/axyron",
        gpu_type="operator-supplied-unverified", gpu_memory_gib=16,
    )
    assert spec["provider"] == "gpuai"
    assert spec["provider_capabilities_verified"] is False
    assert spec["execution_authorized"] is False
    assert spec["persistent_volume_mount"] == "/mnt/vol"
    assert spec["spend"] == "no_instance_created_no_api_call_no_cost"


def test_first_training_moe_profile_matches_authoritative_config():
    with open(os.path.join(ROOT, "configs", "training_axyron_first_real_training_v1.json"), encoding="utf-8") as handle:
        declared = json.load(handle)["architecture"]["config"]
    profile = build_profile("first_training_moe")
    config = profile.config.to_dict()
    for key in (
        "vocab_size", "context_length", "max_context_length", "n_layers",
        "d_model", "n_heads", "n_kv_heads", "d_ff", "position_encoding",
        "norm_type", "mlp_type", "tie_embeddings", "n_routed_experts",
        "n_shared_experts", "n_activated_experts", "seed", "init",
    ):
        assert config[key] == declared[key], key
    assert profile.precision == "bf16" and profile.steps == 1_000
    assert profile.preset_name == "first_training_moe"
    assert profile.config.parameter_accounting()["total_parameters"] == 108_040_704
    assert profile.config.parameter_accounting()["active_parameters_per_token"] == 70_291_968


def test_first_training_command_uses_vps_prepared_tokenizer():
    profile = build_profile("first_training_moe")
    command = build_train_command(
        profile, manifest_path="/mnt/vol/corpus/manifest.json",
        tokenizer_path="/mnt/vol/axyron-first-training/tokenizer/tokenizer.json",
        output_dir="/mnt/vol/runs/first",
    )
    assert "first_training_moe" in command
    assert "--tokenizer" in command
    assert "/mnt/vol/axyron-first-training/tokenizer/tokenizer.json" in command
    assert "--device" in command and "1000" in command and "512" in command


def test_first_training_hardware_requirement_is_an_estimate_not_a_measured_quote():
    requirement = hardware_requirement("first_training_moe", gpu_memory_gib=16)
    assert requirement.min_gpu_count >= 1
    assert requirement.precision == "bf16"
    assert any("not a measured peak" in note for note in requirement.notes)


def test_gpuai_spec_rejects_unknown_tier_and_invalid_mount():
    base = dict(
        preset_name="small_model", image="axyron-native:verified",
        command=["true"], host="gpu.example.invalid", remote_dir="/mnt/vol/axyron",
        gpu_type="unverified", gpu_memory_gib=16,
    )
    import pytest
    with pytest.raises(ValueError, match="invalid_gpuai_tier"):
        build_gpuai_ssh_spec(**base, tier="reserved")
    with pytest.raises(ValueError, match="gpuai_persistent_volume_mount"):
        build_gpuai_ssh_spec(**base, volume_mount="/")


def test_gpuai_preflight_requires_provider_marker_and_persistent_output():
    with tempfile.TemporaryDirectory() as directory:
        volume = os.path.join(directory, "volume")
        output = os.path.join(volume, "runs", "first")
        os.makedirs(output)
        with mock.patch.dict(os.environ, {
            "AXYRON_GPU_PROVIDER": "gpuai", "AXYRON_PERSISTENT_VOLUME": volume,
        }, clear=False):
            report = run_preflight(
                build_profile("small_model"), provider="gpuai", output_dir=output,
                cuda_available=True, torch_available=True, gpu_memory_gib=16,
                free_disk_gib=100, deepspeed_available=False, gpu_count=1,
            )
        checks = {item["id"]: item["status"] for item in report["checks"]}
        assert checks["gpuai_cuda"] == "PASS"
        assert checks["gpuai_provider_marker"] == "PASS"
        assert checks["gpuai_persistent_volume"] == "PASS"


def test_gpuai_preflight_blocks_without_vps_prepared_tokenizer():
    with tempfile.TemporaryDirectory() as directory:
        volume = os.path.join(directory, "volume")
        output = os.path.join(volume, "runs", "first")
        os.makedirs(volume)
        with mock.patch.dict(os.environ, {
            "AXYRON_GPU_PROVIDER": "gpuai", "AXYRON_PERSISTENT_VOLUME": volume,
        }, clear=False):
            report = run_preflight(
                build_profile("first_training_moe"), provider="gpuai", output_dir=output,
                cuda_available=True, torch_available=True, gpu_memory_gib=16,
                free_disk_gib=100, deepspeed_available=False, gpu_count=1,
                tokenizer_path=None,
            )
        checks = {item["id"]: item["status"] for item in report["checks"]}
        assert checks["tokenizer"] == "BLOCKED"


def test_gpuai_storage_preflight_probes_volume_before_run_directory_exists():
    with tempfile.TemporaryDirectory() as directory:
        volume = os.path.join(directory, "volume")
        output = os.path.join(volume, "runs", "not-created-yet")
        os.makedirs(volume)
        with mock.patch.dict(os.environ, {
            "AXYRON_GPU_PROVIDER": "gpuai", "AXYRON_PERSISTENT_VOLUME": volume,
        }, clear=False):
            report = run_preflight(
                build_profile("first_training_moe"), provider="gpuai", output_dir=output,
                cuda_available=True, torch_available=True, gpu_memory_gib=16,
                free_disk_gib=None, deepspeed_available=False, gpu_count=1,
            )
        checks = {item["id"]: item["status"] for item in report["checks"]}
        assert checks["storage"] in ("PASS", "FAIL")


def test_gpuai_preflight_rejects_output_outside_persistent_volume():
    with tempfile.TemporaryDirectory() as directory:
        volume = os.path.join(directory, "volume")
        output = os.path.join(directory, "not-persistent", "run")
        os.makedirs(volume)
        os.makedirs(os.path.dirname(output))
        with mock.patch.dict(os.environ, {
            "AXYRON_GPU_PROVIDER": "gpuai", "AXYRON_PERSISTENT_VOLUME": volume,
        }, clear=False):
            report = run_preflight(
                build_profile("small_model"), provider="gpuai", output_dir=output,
                cuda_available=True, torch_available=True, gpu_memory_gib=16,
                free_disk_gib=100, deepspeed_available=False, gpu_count=1,
            )
        checks = {item["id"]: item["status"] for item in report["checks"]}
        assert checks["gpuai_persistent_volume"] == "FAIL"
