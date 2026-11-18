"""CPU-runnable verification for the GPU training master infrastructure.

Every assertion here runs on CPU. It proves implemented code paths and honest
reporting; it does not prove multi-GPU, CUDA, long-context quality or 250B
feasibility, which are explicitly reported as NOT_VERIFIABLE.
"""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from unittest.mock import patch

import torch

from atomic_native.config import AtomicModelConfig
from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.data_pipeline import (
    DataPipelineConfig,
    DataRegistry,
    DeduplicationIndex,
    PackedCorpus,
    PackedTokenDataset,
    StreamingPackedDataset,
    build_dataloader,
    build_pipeline_manifest,
    deduplicate_documents,
    load_packed_corpus,
    pack_documents,
    pipeline_summary,
    quality_reason,
    save_packed_corpus,
    verify_pipeline_manifest,
)
from atomic_native.distributed_train import (
    ColumnParallelLinear,
    DistributedConfig,
    DistributedSetupError,
    RowParallelLinear,
    build_deepspeed_config,
    environment_summary,
    init_process_group,
    all_reduce_mean_value,
    partition_indices,
    tensor_parallel_plan,
)
import atomic_native.launch as launch_module
from atomic_native.launch import build_profile, build_train_command, build_docker_command, launch_plan, run_preflight
from atomic_native.torch_model import _sdpa_context, initialize_fsdp_meta_module, RMSNorm, RotaryEmbedding
from atomic_native.long_context import (
    kv_cache_equivalence,
    progressive_lengths,
    probe_context_lengths,
)
from atomic_native.providers import (
    GPUOffer,
    hardware_requirement,
    provider_catalog,
    select_offer,
    estimate_cost,
)
from atomic_native.scaling import PRESETS, SCALE_ORDER, get_preset, verify_presets
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_model import AtomicTorchDecoder


def _authorized_docs(count: int = 6) -> list[CorpusDocument]:
    return [
        CorpusDocument(
            id=f"doc-{index}",
            text=f"Document {index}. The archive records routine observations about module {index} "
                 f"and keeps a stable ledger entry number {index * 17}.",
            source="local-authorized-corpus",
            license="internal-research-license",
            provenance="internal-archive-2026",
            authorization="contract:internal-archive-authorization-0001",
        )
        for index in range(count)
    ]


def _write_manifest(directory: str) -> str:
    manifest = build_manifest(_authorized_docs())
    path = os.path.join(directory, "corpus.json")
    save_manifest(manifest, path)
    return path


def _tokenizer_with_vocab(vocab_size: int) -> ByteBPETokenizer:
    merges = []
    for left in range(256):
        for right in range(256):
            if 256 + len(merges) >= vocab_size:
                break
            merges.append((bytes([left]), bytes([right])))
        if 256 + len(merges) >= vocab_size:
            break
    return ByteBPETokenizer(merges)


def _tiny_model(max_context: int = 64) -> AtomicTorchDecoder:
    config = AtomicModelConfig(
        vocab_size=128, context_length=16, max_context_length=max_context,
        n_layers=2, d_model=32, n_heads=4, d_ff=64, n_kv_heads=2,
        position_encoding="rope", norm_type="rmsnorm", mlp_type="swiglu",
        rope_scaling_type="dynamic", rope_scaling_factor=4.0,
    )
    torch.manual_seed(0)
    return AtomicTorchDecoder(config)


class NativeModelArchitectureTest(unittest.TestCase):
    def test_pre_norm_attention_uses_norm1_with_gradient_checkpointing(self):
        model = _tiny_model()
        model.gradient_checkpointing = True
        input_ids = torch.randint(0, model.config.vocab_size, (2, 8))
        _, loss = model(input_ids, input_ids)
        loss.backward()
        for block in model.blocks:
            self.assertIsNotNone(block.norm1.weight.grad)
            self.assertGreater(float(block.norm1.weight.grad.abs().sum()), 0.0)

    def test_manual_attention_matches_causal_sdpa_backend(self):
        config = _tiny_model().config
        manual = AtomicTorchDecoder(config, attention_backend="math").eval()
        sdpa = AtomicTorchDecoder(config, attention_backend="sdpa").eval()
        sdpa.load_state_dict(manual.state_dict())
        input_ids = torch.randint(0, config.vocab_size, (2, 12))
        with torch.no_grad():
            manual_logits, _ = manual(input_ids)
            sdpa_logits, _ = sdpa(input_ids)
        self.assertTrue(torch.allclose(manual_logits, sdpa_logits, atol=1e-5, rtol=1e-5))


class ScalingPresetTest(unittest.TestCase):
    def test_all_presets_are_exact_and_within_target(self):
        report = verify_presets()
        self.assertEqual(set(report), set(SCALE_ORDER))
        for name, row in report.items():
            self.assertTrue(row["within_tolerance"], name)
            self.assertEqual(row["realized_parameters"], get_preset(name).config.parameter_count())

    def test_250b_is_locked_and_near_target(self):
        preset = get_preset("250B")
        self.assertTrue(preset.locked)
        self.assertTrue(preset.lock_reason)
        self.assertGreater(preset.realized_parameters, 249_000_000_000)

    def test_presets_use_long_context_architecture(self):
        for name in ("1B", "7B", "250B"):
            config = PRESETS[name].config
            self.assertEqual(config.position_encoding, "rope")
            self.assertEqual(config.rope_scaling_type, "dynamic")
            self.assertEqual(config.effective_max_context_length, 128_000)

    def test_parameter_formula_matches_real_model_for_smoke_preset(self):
        preset = get_preset("smoke_test")
        model = AtomicTorchDecoder(preset.config)
        self.assertEqual(model.parameter_count(), preset.config.parameter_count())


class LaunchProfileTest(unittest.TestCase):
    def test_profiles_exist_for_every_scale(self):
        for name in SCALE_ORDER:
            profile = build_profile(name)
            self.assertEqual(profile.name, name)
            self.assertGreater(profile.tokens_per_step, 0)
            self.assertEqual(profile.hyperparameters_status, "NOT_TUNED_PLANNING_DEFAULTS")

    def test_250b_profile_locked_and_dry_plan_only(self):
        profile = build_profile("250B")
        self.assertTrue(profile.locked)
        plan = launch_plan(profile, manifest_path="corpus.json",
                           tokenizer_path="tokenizer.json", output_dir="out")
        self.assertEqual(plan["execution"], "DRY_PLAN_ONLY")

    def test_command_uses_torchrun_for_multi_gpu(self):
        profile = build_profile("7B", world_size=8)
        command = build_train_command(profile, manifest_path="corpus.json",
                                      tokenizer_path="tokenizer.json", output_dir="out")
        self.assertEqual(command[0], "torchrun")
        self.assertIn("--nproc_per_node=8", command)
        self.assertIn("atomic_native.train_cli", command)

    def test_30b_command_enters_signed_worker_before_torchrun(self):
        profile = build_profile("30B", world_size=8)
        command = build_train_command(
            profile, manifest_path="/workspace/input/manifest.json",
            tokenizer_path="/workspace/tokenizer/tokenizer.json",
            output_dir="/workspace/persistent/first-real-run",
            confirm_training_window="2026-11-18",
        )
        self.assertEqual(command[:3], ["python3", "-m", "atomic_native.train_cli"])
        self.assertIn("--world-size", command)
        self.assertIn("8", command)
        self.assertIn("--backend", command)
        self.assertIn("nccl", command)
        self.assertIn("--strategy", command)
        self.assertIn("fsdp", command)
        self.assertIn("--checkpoint-backend", command)
        self.assertIn("dcp", command)
        self.assertIn("--attention-backend", command)
        self.assertIn("flash", command)
        self.assertNotEqual(command[0], "torchrun")

    def test_docker_command_binds_and_exports_persistent_volume(self):
        command = build_docker_command(
            "axyron-native:latest", ["python3", "-m", "atomic_native.hardware"],
            volume="/mnt/gpuai-volume",
        )
        self.assertIn("/mnt/gpuai-volume:/workspace/persistent:rw", command)
        self.assertIn("AXYRON_PERSISTENT_VOLUME=/workspace/persistent", command)

    def test_30b_docker_command_requires_and_mounts_all_protected_inputs(self):
        profile = build_profile("30B", world_size=8)
        train_command = build_train_command(
            profile,
            manifest_path="/workspace/input/manifest.json",
            tokenizer_path="/workspace/tokenizer/tokenizer.json",
            output_dir="/workspace/persistent/first-real-run",
            authorization_reference="USER_APPROVAL_2026-11-18",
            budget_approved_usd=25,
            gpu_hourly_cost=1,
            max_wall_clock_seconds=3600,
            confirm_training_window="2026-11-18",
        )
        worker_environment = {
            "ATOMIC_TRAINING_GRANT": "/run/atomic/training-grant.json",
            "ATOMIC_TRAINING_PUBLIC_KEY": "/run/atomic/owner-ed25519-public.pem",
            "ATOMIC_TRAINING_MANIFEST": "/workspace/input/manifest.json",
            "ATOMIC_TRAINING_PROFILE": "30B",
            "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": "USER_APPROVAL_2026-11-18",
            "ATOMIC_TRAINING_WINDOW": "2026-11-18",
            "ATOMIC_TRAINING_BUDGET_USD": "25",
            "ATOMIC_TRAINING_GPU_HOURLY_COST": "1",
            "ATOMIC_TRAINING_MAX_WALL_SECONDS": "3600",
            "ATOMIC_TRAINING_PROVIDER": "gpuai",
            "AXYRON_GPU_PROVIDER": "gpuai",
        }
        docker_command = build_docker_command(
            "axyron-native:latest", train_command,
            volume="/mnt/gpuai-volume",
            input_volume="/mnt/approved-manifest",
            tokenizer_volume="/mnt/approved-tokenizer",
            authorization_volume="/mnt/atomic-authorization",
            worker_environment=worker_environment,
        )
        self.assertIn("/mnt/gpuai-volume:/workspace/persistent:rw", docker_command)
        self.assertIn("/mnt/approved-manifest:/workspace/input:ro", docker_command)
        self.assertIn("/mnt/approved-tokenizer:/workspace/tokenizer:ro", docker_command)
        self.assertIn("/mnt/atomic-authorization:/run/atomic:ro", docker_command)
        self.assertIn("ATOMIC_TRAINING_PROFILE=30B", docker_command)
        self.assertIn("AXYRON_GPU_PROVIDER=gpuai", docker_command)

    def test_30b_docker_command_refuses_missing_protected_mounts(self):
        profile = build_profile("30B", world_size=8)
        train_command = build_train_command(
            profile,
            manifest_path="/workspace/input/manifest.json",
            tokenizer_path="/workspace/tokenizer/tokenizer.json",
            output_dir="/workspace/persistent/first-real-run",
            confirm_training_window="2026-11-18",
        )
        with self.assertRaisesRegex(ValueError, "requires_persistent_input_tokenizer_and_authorization_mounts"):
            build_docker_command("axyron-native:latest", train_command)

    def test_fsdp_meta_initializer_materializes_and_initializes_supported_modules(self):
        with torch.device("meta"):
            linear = torch.nn.Linear(8, 4)
            embedding = torch.nn.Embedding(16, 8)
            norm = RMSNorm(8)
            layer_norm = torch.nn.LayerNorm(8)
            rotary = RotaryEmbedding(8, 10000.0, "dynamic", 15.625, 128_000)
        for module in (linear, embedding, norm, layer_norm, rotary):
            initialize_fsdp_meta_module(module, device="cpu", init_std=0.02)
            self.assertTrue(all(not parameter.is_meta for parameter in module.parameters()))
            self.assertTrue(all(torch.isfinite(parameter).all() for parameter in module.parameters()))
        self.assertEqual(rotary.inv_freq.device.type, "cpu")
        self.assertTrue(torch.isfinite(rotary.inv_freq).all())
        self.assertTrue(torch.allclose(norm.weight, torch.ones_like(norm.weight)))
        self.assertTrue(torch.allclose(layer_norm.weight, torch.ones_like(layer_norm.weight)))
        self.assertTrue(torch.allclose(layer_norm.bias, torch.zeros_like(layer_norm.bias)))

    def test_forced_flash_attention_never_silently_falls_back(self):
        with patch("torch.cuda.is_available", return_value=True), \
             patch("torch.backends.cuda.sdp_kernel", side_effect=RuntimeError("flash unavailable")):
            with self.assertRaisesRegex(RuntimeError, "requested_flash_attention_backend_unavailable"):
                _sdpa_context("flash")

    def test_30b_preflight_blocks_when_train_corpus_cannot_supply_token_budget(self):
        profile = build_profile("30B", world_size=2)
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = os.path.join(directory, "manifest.json")
            with open(manifest_path, "w", encoding="utf-8") as handle:
                handle.write('{"format":"atomic-compact-corpus-manifest-v2"}')
            with patch.object(launch_module, "is_compact_manifest", return_value=True), \
                 patch.object(launch_module, "verify_compact_manifest",
                              return_value={"counts": {"train": 10, "validation": 2}}), \
                 patch.object(launch_module, "load_compact_manifest",
                              return_value={"splits": {"train": {"bytes": 1_000}}}):
                report = run_preflight(
                    profile, manifest_path=manifest_path,
                    cuda_available=False, torch_available=True,
                )
        checks = {item["id"]: item for item in report["checks"]}
        self.assertEqual(checks["training_corpus_capacity"]["status"], "FAIL")
        self.assertIn("repeated epochs or more authorized data", checks["training_corpus_capacity"]["detail"])
        self.assertEqual(report["status"], "FAIL")

    def test_30b_launch_plan_is_preflight_required_not_ready(self):
        profile = build_profile("30B", world_size=2)
        plan = launch_plan(
            profile, manifest_path="manifest.json",
            tokenizer_path="tokenizer.json", output_dir="out",
            confirm_training_window="2026-11-18",
        )
        self.assertEqual(plan["execution"], "PREFLIGHT_REQUIRED")
        self.assertEqual(plan["train_command"][0], "python3")
        self.assertIn("--backend", plan["train_command"])
        self.assertIn("nccl", plan["train_command"])

    def test_preflight_blocks_without_dataset(self):
        report = run_preflight(build_profile("smoke_test"))
        self.assertIn("dataset_manifest", report["blockers"])
        self.assertNotEqual(report["status"], "PASS")

    def test_preflight_fails_bf16_without_cuda(self):
        profile = build_profile("small_model")
        report = run_preflight(profile, cuda_available=False)
        ids = {check["id"]: check["status"] for check in report["checks"]}
        self.assertEqual(ids["precision_backend"], "FAIL")

    def test_preflight_passes_smoke_with_supplied_artifacts(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = _write_manifest(directory)
            tokenizer_path = os.path.join(directory, "tokenizer.json")
            _tokenizer_with_vocab(1024).save(tokenizer_path)
            report = run_preflight(
                build_profile("smoke_test"), manifest_path=manifest_path,
                tokenizer_path=tokenizer_path, checkpoint_dir=directory,
                cuda_available=False, gpu_memory_gib=None,
            )
        self.assertEqual(report["status"], "PASS", report["blockers"])
        self.assertIn("memory", report["not_verifiable"])

    def test_preflight_rejects_tokenizer_vocab_mismatch(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = _write_manifest(directory)
            tokenizer_path = os.path.join(directory, "tokenizer.json")
            _tokenizer_with_vocab(512).save(tokenizer_path)
            report = run_preflight(build_profile("smoke_test"), manifest_path=manifest_path,
                                   tokenizer_path=tokenizer_path, checkpoint_dir=directory,
                                   cuda_available=False)
        ids = {check["id"]: check["status"] for check in report["checks"]}
        self.assertEqual(ids["tokenizer"], "FAIL")


class DataPipelineTest(unittest.TestCase):
    def test_quality_filter_rejects_short_and_control_heavy_text(self):
        config = DataPipelineConfig()
        self.assertEqual(quality_reason("short", config), "too_short")
        noisy = "a" + "\x00" * 40
        self.assertEqual(quality_reason(noisy, config), "too_many_control_characters")
        good = "A complete sentence with enough characters to pass the configured minimum."
        self.assertIsNone(quality_reason(good, config))

    def test_deduplication_detects_exact_and_near_duplicates(self):
        config = DataPipelineConfig(near_dup_jaccard_threshold=0.8)
        texts = [
            "The archive contains a long routine description of the ledger and the modules. " * 3,
            "The archive contains a long routine description of the ledger and the modules. " * 3,
            "The archive contains a long routine description of the ledger and the modules! " * 3,
            "A completely different document about a separate subject with other words entirely. " * 3,
        ]
        documents = [
            CorpusDocument(f"d{i}", text, "src", "lic", "prov", "contract:auth-000{i}")
            for i, text in enumerate(texts)
        ]
        kept, report = deduplicate_documents(documents, config)
        self.assertEqual(len(kept), 2)
        self.assertGreaterEqual(report["exact_duplicates"], 1)
        self.assertGreaterEqual(report["near_duplicates"], 1)

    def test_near_duplicate_index_checks_multiple_deterministic_buckets(self):
        index = DeduplicationIndex(DataPipelineConfig(near_dup_jaccard_threshold=0.8))
        original = "The archive contains a stable ledger with module records and routine observations. " * 3
        variant = original.replace("The archive", "This archive", 1)
        self.assertIsNone(index.check(original))
        self.assertEqual(index.check(variant), "near_duplicate")

    def test_packing_and_dataloader_shapes(self):
        tokenizer = ByteBPETokenizer()
        documents = _authorized_docs(4)
        packed = pack_documents(documents, tokenizer, 32, separator_token_id=0)
        self.assertEqual(packed.num_tokens % 32, 1)
        dataset = PackedTokenDataset(packed)
        x, y = dataset[0]
        self.assertEqual(tuple(x.shape), (32,))
        self.assertEqual(tuple(y.shape), (32,))
        last_x, last_y = dataset[len(dataset) - 1]
        self.assertEqual(tuple(last_x.shape), (32,))
        self.assertEqual(tuple(last_y.shape), (32,))
        loader = build_dataloader(dataset, batch_size=2)
        xb, yb = next(iter(loader))
        self.assertEqual(tuple(xb.shape), (2, 32))
        self.assertEqual(tuple(yb.shape), (2, 32))

        # Exact-multiple token counts still need one look-ahead target token.
        exact_multiple = PackedCorpus(
            input_ids=torch.arange(64, dtype=torch.long),
            sequence_length=32,
            tokenizer_hash="fixture",
            document_count=1,
        )
        exact_dataset = PackedTokenDataset(exact_multiple)
        self.assertEqual(len(exact_dataset), 1)
        self.assertEqual(tuple(exact_dataset[0][0].shape), (32,))
        self.assertEqual(tuple(exact_dataset[0][1].shape), (32,))

    def test_streaming_dataset_yields_windows(self):
        tokenizer = ByteBPETokenizer()
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "docs.jsonl")
            with open(path, "w", encoding="utf-8") as handle:
                for index, document in enumerate(_authorized_docs(5)):
                    handle.write(json.dumps({
                        "id": f"s{index}", "text": document.text, "source": document.source,
                        "license": document.license, "provenance": document.provenance,
                        "authorization": document.authorization,
                    }) + "\n")
            dataset = StreamingPackedDataset(path, tokenizer, 16, shuffle_buffer=0)
            windows = list(dataset)
        self.assertGreater(len(windows), 0)
        self.assertEqual(tuple(windows[0][0].shape), (16,))

    def test_packed_cache_round_trip_and_digest_check(self):
        tokenizer = ByteBPETokenizer()
        packed = pack_documents(_authorized_docs(4), tokenizer, 16)
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "packed.pt")
            digest = save_packed_corpus(packed, path)
            loaded = load_packed_corpus(path, expected_sha256=digest)
            self.assertTrue(torch.equal(loaded.input_ids, packed.input_ids))
            with self.assertRaises(ValueError):
                load_packed_corpus(path, expected_sha256="0" * 64)

    def test_registry_is_append_only_and_verifies_tampering(self):
        tokenizer = ByteBPETokenizer()
        packed = pack_documents(_authorized_docs(4), tokenizer, 16, source_manifest_hash="a" * 64)
        manifest = build_pipeline_manifest(packed, split="train", code_sha="b" * 40,
                                           source_manifest_hash="a" * 64)
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = os.path.join(directory, "pipeline.json")
            with open(manifest_path, "w", encoding="utf-8") as handle:
                json.dump(manifest, handle)
            registry = DataRegistry(os.path.join(directory, "registry.json"))
            registry.add_version("v1", manifest_path)
            with self.assertRaises(ValueError):
                registry.add_version("v1", manifest_path)
            entry, loaded = registry.load_version("v1")
            self.assertEqual(entry["num_tokens"], packed.num_tokens)
            self.assertEqual(loaded["code_sha"], "b" * 40)
            manifest["code_sha"] = "c" * 40
            with open(manifest_path, "w", encoding="utf-8") as handle:
                json.dump(manifest, handle)
            with self.assertRaises(ValueError):
                registry.load_version("v1")

    def test_pipeline_manifest_hash_is_strict(self):
        tokenizer = ByteBPETokenizer()
        packed = pack_documents(_authorized_docs(4), tokenizer, 16)
        manifest = build_pipeline_manifest(packed, split="train", code_sha="d" * 40)
        verify_pipeline_manifest(manifest)
        manifest["num_tokens"] += 1
        with self.assertRaises(ValueError):
            verify_pipeline_manifest(manifest)

    def test_summary_documents_limitations(self):
        summary = pipeline_summary()
        self.assertTrue(summary["features"]["append_only_registry"])
        self.assertTrue(any("No dataset download" in item for item in summary["limitations"]))


class LongContextTest(unittest.TestCase):
    def test_progressive_lengths_reach_128k(self):
        self.assertEqual(progressive_lengths(), [8192, 16384, 32768, 65536, 128000])

    def test_kv_cache_matches_full_forward(self):
        model = _tiny_model(max_context=256)
        ids = torch.randint(0, 128, (1, 12))
        report = kv_cache_equivalence(model, ids)
        self.assertTrue(report["verified"], report)

    def test_dynamic_rope_cached_decode_requires_a_fixed_context_length(self):
        model = _tiny_model(max_context=256).eval()
        ids = torch.randint(0, 128, (1, 12))
        with torch.no_grad():
            with self.assertRaisesRegex(ValueError, "cached_dynamic_rope_requires_fixed_context_length"):
                model.forward_with_cache(ids[:, :-1], use_cache=True)
            _, fixed_cache = model.forward_with_cache(
                ids[:, :-1], use_cache=True, rope_context_length=ids.shape[1],
            )
            with self.assertRaisesRegex(ValueError, "cached_dynamic_rope_context_length_mismatch"):
                model.forward_with_cache(
                    ids[:, -1:], past_key_values=fixed_cache, use_cache=True,
                    rope_context_length=ids.shape[1] + 1,
                )
            logits, _ = model.forward_with_cache(
                ids[:, -1:], past_key_values=fixed_cache, use_cache=True,
            )
        self.assertEqual(tuple(logits.shape), (1, 1, model.config.vocab_size))

    def test_probe_reports_verified_and_exceeds_config(self):
        model = _tiny_model(max_context=32)
        report = probe_context_lengths(model, lengths=[8, 16, 64], device="cpu")
        states = {row["context_length"]: row["state"] for row in report["results"]}
        self.assertEqual(states[8], "VERIFIED_FORWARD")
        self.assertEqual(states[64], "EXCEEDS_CONFIGURED_MAX")
        self.assertEqual(report["capability_claim"], "NOT_EVALUATED")
        self.assertFalse(report["capability_evaluated"])

    def test_probe_refuses_large_cpu_lengths(self):
        model = _tiny_model(max_context=256)
        report = probe_context_lengths(model, lengths=[16], device="cpu", cpu_max_length=8)
        self.assertEqual(report["results"][0]["state"], "NOT_VERIFIABLE_ON_CPU")


class DistributedTest(unittest.TestCase):
    def test_environment_summary_is_honest(self):
        summary = environment_summary()
        self.assertIn(summary["implementation_state"]["pipeline_parallel"], {"NOT_IMPLEMENTED", "IMPLEMENTED_CPU_GLOO_MANUAL_GPIPE_DCP_REQUIRED_NOT_VERIFIED_MULTI_GPU"})
        self.assertEqual(summary["implementation_state"]["multi_gpu_execution"], "NOT_VERIFIED")
        self.assertNotEqual(summary["implementation_state"]["zero"], "IMPLEMENTED")

    def test_tensor_parallel_plan_reports_model_integration_and_pipeline_gap(self):
        plan = tensor_parallel_plan(64, 8, 4, tp_size=2, pp_size=1, dp_size=2)
        self.assertEqual(plan["local_attention_heads"], 4)
        self.assertEqual(plan["implementation_state"]["model_attention_mlp_tp_integration"], "IMPLEMENTED")
        self.assertEqual(plan["implementation_state"]["pipeline_parallel_execution"], "AVAILABLE_NOT_ENABLED")

    def test_parallel_linear_primitives_shapes_single_process(self):
        column = ColumnParallelLinear(8, 16, world_size=2, rank=0)
        self.assertEqual(tuple(column(torch.randn(3, 8)).shape), (3, 8))
        row = RowParallelLinear(8, 16, world_size=1, rank=0)
        self.assertEqual(tuple(row(torch.randn(3, 8)).shape), (3, 16))
        distributed_row = RowParallelLinear(8, 16, world_size=2, rank=0)
        with self.assertRaisesRegex(DistributedSetupError, "row_parallel_requires_initialized_process_group"):
            distributed_row(torch.randn(3, 4))

    def test_partition_indices_is_deterministic_and_disjoint(self):
        parts = [partition_indices(10, 3, rank) for rank in range(3)]
        self.assertEqual(parts, [[0, 3, 6], [1, 4, 7], [2, 5, 8]])
        self.assertEqual(len(set().union(*[set(part) for part in parts])), 9)

    def test_deepspeed_config_is_valid_and_strategy_validation_is_honest(self):
        config = build_deepspeed_config(train_micro_batch_size_per_gpu=2,
                                        gradient_accumulation_steps=4, world_size=8)
        self.assertEqual(config["train_batch_size"], 64)
        dconfig = DistributedConfig(enabled=False)
        dconfig.validate()

    def test_enabled_distributed_mode_requires_an_implemented_strategy(self):
        with self.assertRaisesRegex(ValueError, "enabled_distributed_requires_strategy"):
            DistributedConfig(enabled=True).validate()
        # ZeRO trainer path is integrated behind optional DeepSpeed runtime;
        # config validation allows it but execution remains runtime-gated.
        DistributedConfig(enabled=True, strategy="zero", data_parallel_size=1).validate()
        # Tensor-parallel model runtime is implemented (attention/MLP sharding,
        # TP-only or DP+TP DCP checkpoints). FSDP+TP remains fail-closed.
        DistributedConfig(enabled=True, strategy="ddp", data_parallel_size=1, tensor_parallel_size=2).validate()
        with self.assertRaisesRegex(ValueError, "tensor_parallel_with_fsdp_not_implemented"):
            DistributedConfig(enabled=True, strategy="fsdp", data_parallel_size=1, tensor_parallel_size=2).validate()
        # Pipeline parallel runtime is implemented for PP-only manual GPipe
        # (CPU/Gloo, DCP required at training time); composed TP/PP is fail-closed.
        DistributedConfig(enabled=True, strategy="ddp", data_parallel_size=1, tensor_parallel_size=1, pipeline_parallel_size=2).validate()
        with self.assertRaisesRegex(ValueError, "pipeline_parallel_composed_parallelism_not_implemented"):
            DistributedConfig(enabled=True, strategy="ddp", data_parallel_size=1, tensor_parallel_size=2, pipeline_parallel_size=2).validate()
        with self.assertRaisesRegex(ValueError, "pipeline_parallel_strategy_not_supported"):
            DistributedConfig(enabled=True, strategy="fsdp", data_parallel_size=1, tensor_parallel_size=1, pipeline_parallel_size=2).validate()

    def test_disabled_distributed_mode_ignores_stale_torchrun_environment(self):
        with patch.dict(os.environ, {
            "WORLD_SIZE": "8", "RANK": "3", "LOCAL_RANK": "3",
        }):
            state = init_process_group(DistributedConfig(enabled=False), device="cpu")
        self.assertEqual(state.world_size, 1)
        self.assertEqual(state.rank, 0)
        self.assertFalse(state.initialized)
        self.assertEqual(all_reduce_mean_value(3.5), 3.5)

    def test_distributed_data_parallel_size_must_match_torchrun(self):
        with patch.dict(os.environ, {
            "WORLD_SIZE": "2", "RANK": "0", "LOCAL_RANK": "0",
            "MASTER_ADDR": "127.0.0.1", "MASTER_PORT": "29500",
        }):
            with self.assertRaisesRegex(DistributedSetupError, "distributed_data_parallel_size_mismatch"):
                init_process_group(
                    DistributedConfig(enabled=True, strategy="ddp", data_parallel_size=1),
                    device="cpu",
                )

    def test_pipeline_parallel_size_is_rejected_by_default(self):
        with self.assertRaises(ValueError):
            DistributedConfig(pipeline_parallel_size=0).validate()


class ProviderTest(unittest.TestCase):
    def test_catalog_makes_no_api_calls(self):
        catalog = provider_catalog()
        self.assertTrue(catalog["no_api_calls"])
        self.assertTrue(catalog["no_spend"])
        self.assertEqual(catalog["credentials_referenced_by_name_only"],
                         ["HF_TOKEN"])
        self.assertEqual(catalog["exclusive_provider"], "gpuai")
        self.assertNotIn("hf_", json.dumps(catalog))

    def test_hardware_requirement_and_offer_selection(self):
        requirement = hardware_requirement("first_training_moe", gpu_memory_gib=80)
        self.assertGreaterEqual(requirement.min_gpu_count, 1)
        offers = [
            GPUOffer("runpod", "A100", 80, 8, hourly_price_usd=2.0),
            GPUOffer("gpuai", "H100", 80, 8, hourly_price_usd=3.0),
        ]
        selection = select_offer(requirement, offers)
        self.assertEqual(selection["selected"]["provider"], "gpuai")
        self.assertEqual(selection["selected"]["gpu_type"], "H100")
        self.assertEqual(len(selection["rejected_non_gpuai"]), 1)

    def test_cost_is_not_invented_without_price(self):
        result = estimate_cost(None, 8, 10)
        self.assertIsNone(result["estimated_cost_usd"])
        self.assertEqual(estimate_cost(2.0, 8, 10)["estimated_cost_usd"], 160.0)


if __name__ == "__main__":
    unittest.main()
