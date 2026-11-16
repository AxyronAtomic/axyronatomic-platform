import hashlib
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch

from atomic_native.config import AtomicModelConfig
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_model import AtomicTorchDecoder, MoeFeedForward
from atomic_native.torch_train import (
    build_scheduler,
    checkpoint_artifact_paths,
    evaluate_loss,
    evaluate_stream_loss,
    load_training_checkpoint,
    read_training_checkpoint,
    save_training_checkpoint,
    train_native,
)
from atomic_native.resource_estimate import (
    TEN_B_PRESET,
    estimate_decoder_resources,
    estimate_for_config,
    evaluate_memory_fit,
    required_memory_gib,
    validate_hardware,
)


def tiny_config(vocab_size=280):
    return AtomicModelConfig(vocab_size=vocab_size, context_length=8, n_layers=1,
                             d_model=16, n_heads=2, d_ff=32, seed=11)


def training_texts():
    return ["native atomic training sample " * 8 for _ in range(4)]


def validation_texts():
    return ["validation document for native model " * 8 for _ in range(3)]


def make_tokenizer(texts=None):
    return ByteBPETokenizer.train(texts or training_texts(), vocab_size=280)


def manifest_path_for(checkpoint):
    return checkpoint_artifact_paths(checkpoint)[1]



class EvaluationMetricTests(unittest.TestCase):
    class ModelWithRouterAuxiliaryLoss:
        def __init__(self):
            self.last_aux_loss = torch.tensor(100.0)
            self.training = True

        def eval(self):
            self.training = False

        def train(self):
            self.training = True

        def __call__(self, inputs, targets):
            return None, torch.tensor(2.5)

    def test_evaluation_loss_excludes_moe_router_auxiliary_loss(self):
        model = self.ModelWithRouterAuxiliaryLoss()
        data = torch.arange(16, dtype=torch.long)
        result = evaluate_loss(
            model, data, data, context_length=2, batch_size=1,
            batches=1, device="cpu",
        )
        self.assertEqual(result["train"], 2.5)
        self.assertEqual(result["validation"], 2.5)
        self.assertTrue(model.training)

    def test_stream_evaluation_loss_excludes_moe_router_auxiliary_loss(self):
        model = self.ModelWithRouterAuxiliaryLoss()

        class FakeIterator:
            def next_batch(self, allow_partial=True):
                batch = torch.ones((2, 2), dtype=torch.long)
                return batch, batch

        with mock.patch("atomic_native.torch_train.StreamingTokenWindows"):
            with mock.patch("atomic_native.torch_train.StreamBatchIterator", return_value=FakeIterator()):
                result = evaluate_stream_loss(
                    model, spec=object(), tokenizer=object(), context_length=2,
                    batch_size=2, batches=1, device="cpu",
                )
        self.assertEqual(result, 2.5)
        self.assertTrue(model.training)


class MoeArchitectureTests(unittest.TestCase):
    def test_router_auxiliary_loss_normalizes_top_k_assignment_frequency(self):
        config = tiny_config()
        config.n_routed_experts = 4
        config.n_shared_experts = 1
        config.n_activated_experts = 2
        config.moe_router_aux_loss_coef = 1.0
        config.moe_router_z_loss_coef = 0.0
        config.validate()

        moe = MoeFeedForward(config)
        moe.eval()
        inputs = torch.randn(2, 3, config.d_model)
        moe(inputs)

        metrics = moe.last_router_metrics
        token_count = inputs.shape[0] * inputs.shape[1]
        importance = metrics["routed_expert_prob_mass"] / token_count
        load = metrics["routed_expert_counts"] / (token_count * config.n_activated_experts)
        expected = config.n_routed_experts * torch.sum(importance * load)
        self.assertTrue(torch.allclose(metrics["router_aux_loss"], expected, atol=1e-6))
        self.assertTrue(torch.allclose(moe.last_aux_loss, expected, atol=1e-6))


class NativeConfigTests(unittest.TestCase):
    def test_rejects_invalid_dimensions_and_forbidden_identity(self):
        invalid = [
            {"vocab_size": 0},
            {"context_length": 0},
            {"n_layers": 0},
            {"d_model": 0},
            {"n_heads": 0},
            {"d_ff": 0},
            {"d_ff": 8},
            {"n_heads": 64},
            {"seed": -1},
            {"version": "qwen-pretrain"},
            {"version": "atomic-1.1"},
            {"model_name": "other"},
            {"architecture": "moe"},
            {"dropout": float("nan")},
        ]
        for kwargs in invalid:
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    AtomicModelConfig(**kwargs).validate()

    def test_accepts_explicit_native_configuration(self):
        config = AtomicModelConfig()
        config.validate()
        self.assertEqual(config.init, "random")
        self.assertTrue(config.config_hash())
        self.assertEqual(AtomicModelConfig.from_dict(config.to_dict()).config_hash(), config.config_hash())


class NativeArchitectureTests(unittest.TestCase):
    def test_initialization_is_reproducible_and_does_not_consume_global_rng(self):
        config = tiny_config()
        torch.manual_seed(999)
        before = torch.random.get_rng_state().clone()
        first = AtomicTorchDecoder(config)
        after = torch.random.get_rng_state()
        torch.manual_seed(123)
        second = AtomicTorchDecoder(config)
        self.assertTrue(torch.equal(before, after))
        for left, right in zip(first.state_dict().values(), second.state_dict().values()):
            self.assertTrue(torch.equal(left, right))
        self.assertTrue(first.native_random_init)

    def test_forward_shapes_causal_mask_and_loss(self):
        config = tiny_config()
        model = AtomicTorchDecoder(config)
        ids = torch.randint(0, config.vocab_size, (2, 8))
        logits, loss = model(ids, ids)
        self.assertEqual(tuple(logits.shape), (2, 8, config.vocab_size))
        self.assertTrue(torch.isfinite(loss).item())
        changed = ids.clone()
        changed[:, -1] = (changed[:, -1] + 1) % config.vocab_size
        changed_logits, _ = model(changed)
        self.assertTrue(torch.allclose(logits[:, :-1], changed_logits[:, :-1], atol=1e-6))

    def test_parameter_count_matches_resource_formula(self):
        config = tiny_config()
        model = AtomicTorchDecoder(config)
        estimate = estimate_for_config(config)
        self.assertEqual(model.parameter_count(), estimate.parameters)

    def test_input_validation(self):
        config = tiny_config()
        model = AtomicTorchDecoder(config)
        with self.assertRaisesRegex(ValueError, "sequence_exceeds_context_length"):
            model(torch.zeros((1, config.context_length + 1), dtype=torch.long))
        with self.assertRaisesRegex(ValueError, "input_ids_out_of_vocab_range"):
            model(torch.tensor([[config.vocab_size]], dtype=torch.long))
        with self.assertRaisesRegex(ValueError, "input_ids_must_be_integer_tensor"):
            model(torch.zeros((1, 2), dtype=torch.float32))

    def test_sampling_controls_and_validation(self):
        config = tiny_config()
        model = AtomicTorchDecoder(config)
        ids = torch.tensor([[1, 2, 3]], dtype=torch.long)
        output = model.generate(ids, max_new_tokens=2, temperature=0.8, top_k=10, top_p=0.9)
        self.assertEqual(tuple(output.shape), (1, 5))

    def test_dynamic_rope_cache_uses_one_fixed_context(self):
        config = AtomicModelConfig(
            vocab_size=280, context_length=4, max_context_length=12,
            n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11,
            position_encoding="rope", rope_scaling_type="dynamic",
        )
        model = AtomicTorchDecoder(config)
        prompt = torch.tensor([[1, 2, 3]], dtype=torch.long)

        with self.assertRaisesRegex(ValueError, "cached_dynamic_rope_requires_fixed_context_length"):
            model.forward_with_cache(prompt, use_cache=True)

        _, cache = model.forward_with_cache(
            prompt, use_cache=True, rope_context_length=8
        )
        self.assertEqual(cache.rope_context_length, 8)
        next_token = torch.tensor([[4]], dtype=torch.long)
        logits, next_cache = model.forward_with_cache(
            next_token, past_key_values=cache, use_cache=True,
            rope_context_length=8,
        )
        self.assertEqual(tuple(logits.shape), (1, 1, config.vocab_size))
        self.assertEqual(next_cache.rope_context_length, 8)

        with self.assertRaisesRegex(ValueError, "cached_dynamic_rope_context_length_mismatch"):
            model.forward_with_cache(
                next_token, past_key_values=cache, use_cache=True,
                rope_context_length=9,
            )

        generated = model.generate(prompt, max_new_tokens=3)
        self.assertEqual(tuple(generated.shape), (1, 6))
        for kwargs, error in (
            ({"top_p": 0}, "top_p_must_be_in_open_closed_unit_interval"),
            ({"top_p": 1.5}, "top_p_must_be_in_open_closed_unit_interval"),
            ({"top_p": float("nan")}, "top_p_must_be_in_open_closed_unit_interval"),
            ({"eos_token_id": config.vocab_size}, "invalid_eos_token_id"),
            ({"max_new_tokens": 5000}, "max_new_tokens_must_be_nonnegative_integer"),
        ):
            with self.subTest(kwargs=kwargs):
                with self.assertRaisesRegex(ValueError, error):
                    model.generate(prompt, **kwargs)


class NativeResourceTests(unittest.TestCase):
    def test_10b_estimate_is_not_a_small_gpu_training_plan(self):
        estimate = estimate_decoder_resources(**TEN_B_PRESET)
        self.assertGreater(estimate.parameters, 8_000_000_000)
        self.assertGreater(estimate.fp32_adamw_training_floor_gib, 100.0)
        self.assertGreater(estimate.total_estimate_gib, estimate.fp32_adamw_training_floor_gib)
        self.assertGreater(estimate.mixed_precision_training_floor_gib, estimate.fp32_adamw_training_floor_gib)
        self.assertGreater(estimate.mixed_precision_overhead_gib, 0.0)
        self.assertGreater(estimate.inference_checkpoint_gib, 0.0)
        self.assertGreater(estimate.training_checkpoint_gib, estimate.inference_checkpoint_gib)
        self.assertGreaterEqual(len(estimate.recommended_strategies), 4)
        self.assertTrue(any("autocast" in assumption for assumption in estimate.assumptions))
        with self.assertRaisesRegex(ValueError, "insufficient_free_memory_for_estimated_training"):
            validate_hardware(estimate, 16.0)
        validate_hardware(estimate, 16.0, allow_override=True)

    def test_small_estimate_fits_and_precision_is_validated(self):
        estimate = estimate_decoder_resources(vocab_size=280, context_length=8, layers=1, width=16, ff_width=32)
        validate_hardware(estimate, 16.0)
        with self.assertRaisesRegex(ValueError, "unsupported_precision"):
            estimate_decoder_resources(vocab_size=280, context_length=8, layers=1, width=16, ff_width=32, precision="int8")
        with self.assertRaisesRegex(ValueError, "invalid_safety_margin"):
            validate_hardware(estimate, 16.0, safety_margin=1.0)

    def test_estimate_matches_fp32_training_and_mixed_precision_adds_memory(self):
        gib = 1024 ** 3
        config = tiny_config()
        fp32 = estimate_for_config(config, batch_size=2, precision="fp32")
        bf16 = estimate_for_config(config, batch_size=2, precision="bf16")
        parameters = fp32.parameters
        self.assertAlmostEqual(fp32.fp32_weights_gib, parameters * 4 / gib)
        self.assertAlmostEqual(fp32.fp32_gradients_gib, parameters * 4 / gib)
        self.assertAlmostEqual(fp32.adamw_optimizer_state_gib, parameters * 8 / gib)
        self.assertAlmostEqual(fp32.fp32_adamw_training_floor_gib, parameters * 16 / gib)
        self.assertAlmostEqual(bf16.mixed_precision_overhead_gib, parameters * 2 / gib)
        self.assertAlmostEqual(bf16.mixed_precision_training_floor_gib, parameters * 18 / gib)
        self.assertAlmostEqual(fp32.total_estimate_gib, fp32.fp32_adamw_training_floor_gib + fp32.activation_estimate_gib)
        self.assertAlmostEqual(bf16.total_estimate_gib, bf16.mixed_precision_training_floor_gib + bf16.activation_estimate_gib)
        self.assertGreater(bf16.total_estimate_gib, fp32.total_estimate_gib)
        self.assertAlmostEqual(fp32.fp16_weights_gib, parameters * 2 / gib)
        self.assertAlmostEqual(fp32.bf16_weights_gib, parameters * 2 / gib)
        self.assertAlmostEqual(fp32.inference_checkpoint_gib, parameters * 4 / gib)
        self.assertAlmostEqual(fp32.training_checkpoint_gib, parameters * 12 / gib)
        # comprehensive required memory includes runtime/workspace overhead proxy
        self.assertAlmostEqual(required_memory_gib(fp32, 0.1), fp32.estimated_total_gib * 1.1)
        self.assertGreaterEqual(fp32.estimated_total_gib, fp32.total_estimate_gib)
        validate_hardware(fp32, fp32.estimated_total_gib, safety_margin=0.0)
        with self.assertRaisesRegex(ValueError, "insufficient_free_memory_for_estimated_training"):
            validate_hardware(bf16, fp32.estimated_total_gib, safety_margin=0.0)
        with self.assertRaisesRegex(ValueError, "insufficient_free_memory_for_estimated_training"):
            validate_hardware(fp32, fp32.estimated_total_gib, safety_margin=0.01)

    def test_memory_fit_uses_free_memory_and_reports_without_changing_estimate(self):
        config = tiny_config()
        estimate = estimate_for_config(config, batch_size=2, precision="bf16")
        required = required_memory_gib(estimate, safety_margin=0.1)
        original_total = estimate.estimated_total_gib
        insufficient_free = max(required * 0.5, required - 0.000001)
        insufficient_free = min(insufficient_free, required - 1e-9)
        with self.assertRaisesRegex(ValueError, "insufficient_free_memory_for_estimated_training"):
            evaluate_memory_fit(estimate, total_memory_gib=required + 10, free_memory_gib=insufficient_free,
                                safety_margin=0.1, allow_override=False)
        overridden = evaluate_memory_fit(
            estimate, total_memory_gib=required + 10, free_memory_gib=insufficient_free,
            safety_margin=0.1, allow_override=True,
        )
        self.assertFalse(overridden["sufficient"])
        self.assertTrue(overridden["override_used"])
        self.assertEqual(overridden["estimated_total_gib"], original_total)
        self.assertEqual(overridden["legacy_total_estimate_gib"], estimate.total_estimate_gib)
        self.assertEqual(overridden["required_with_margin_gib"], required)
        self.assertEqual(overridden["total_memory_gib"], required + 10)
        self.assertAlmostEqual(overridden["free_memory_gib"], insufficient_free)
        self.assertFalse(overridden["activation_is_measured_peak"])
        self.assertFalse(overridden["is_measured"])
        sufficient = evaluate_memory_fit(
            estimate, total_memory_gib=required + 10, free_memory_gib=required + 0.001,
            safety_margin=0.1, allow_override=False,
        )
        self.assertTrue(sufficient["sufficient"])
        self.assertFalse(sufficient["override_used"])
        self.assertEqual(estimate.estimated_total_gib, original_total)


class NativeTrainingTests(unittest.TestCase):
    def test_training_scheduler_accumulation_checkpoint_and_resume(self):
        texts, validation = training_texts(), validation_texts()
        tokenizer = make_tokenizer(texts)
        config = tiny_config(len(tokenizer))
        with tempfile.TemporaryDirectory() as td:
            result = train_native(
                config, tokenizer, texts, validation, output_dir=td, steps=3,
                batch_size=2, learning_rate=1e-3, eval_interval=1, eval_batches=1,
                checkpoint_interval=1, device="cpu", warmup_steps=2,
                scheduler_type="linear", grad_accum_steps=2, precision="fp32",
                corpus_manifest_hash="test-manifest", scheduler_total_steps=4,
            )
            self.assertEqual(result["step"], 3)
            self.assertFalse(result["interrupted"])
            self.assertEqual(len(result["history"]), 3)
            self.assertTrue(all("validation" in row for row in result["history"]))
            checkpoint = os.path.join(td, "checkpoint-last.pt")
            record = read_training_checkpoint(checkpoint)
            self.assertTrue(record["integrity_verified"])
            self.assertFalse(record["authenticity_verified"])
            self.assertEqual(record["payload"]["training"]["grad_accum_steps"], 2)

            resumed = train_native(
                config, tokenizer, texts, validation, output_dir=td, steps=1,
                batch_size=2, learning_rate=1e-3, eval_interval=1, eval_batches=1,
                checkpoint_interval=1, device="cpu", warmup_steps=2,
                scheduler_type="linear", grad_accum_steps=2, precision="fp32",
                corpus_manifest_hash="test-manifest", resume=checkpoint,
                scheduler_total_steps=4,
            )
            self.assertEqual(resumed["step"], 4)

    def test_bf16_cpu_training_executes(self):
        texts = training_texts()
        tokenizer = make_tokenizer(texts)
        config = tiny_config(len(tokenizer))
        with tempfile.TemporaryDirectory() as td:
            result = train_native(config, tokenizer, texts, validation_texts(),
                                  output_dir=td, steps=1, batch_size=2, eval_interval=1,
                                  eval_batches=1, checkpoint_interval=1, device="cpu",
                                  precision="bf16")
            self.assertEqual(result["precision"], "bf16")
            self.assertTrue(result["history"][0]["validation"] is not None)

    def test_training_rejects_missing_validation_and_bad_precision(self):
        texts = training_texts()
        tokenizer = make_tokenizer(texts)
        config = tiny_config(len(tokenizer))
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaisesRegex(ValueError, "validation_corpus_required"):
                train_native(config, tokenizer, texts, [], output_dir=td, steps=1, device="cpu")
            with self.assertRaisesRegex(ValueError, "fp16_precision_requires_cuda"):
                train_native(config, tokenizer, texts, validation_texts(), output_dir=td,
                             steps=1, device="cpu", precision="fp16")
            with self.assertRaisesRegex(ValueError, "cuda_device_requested_but_unavailable"):
                train_native(config, tokenizer, texts, validation_texts(), output_dir=td,
                             steps=1, device="cuda")

    def test_training_interruption_during_step_publishes_no_partial_checkpoint(self):
        texts = training_texts()
        tokenizer = make_tokenizer(texts)
        config = tiny_config(len(tokenizer))
        with tempfile.TemporaryDirectory() as td:
            with mock.patch("atomic_native.torch_train.sample_batch", side_effect=KeyboardInterrupt):
                result = train_native(config, tokenizer, texts, validation_texts(),
                                      output_dir=td, steps=2, device="cpu")
            self.assertTrue(result["interrupted"])
            self.assertFalse(os.path.exists(os.path.join(td, "checkpoint-interrupt.pt")))
            self.assertFalse(os.path.exists(os.path.join(td, "checkpoint-last.pt")))

    def test_fp16_checkpoint_round_trip_restores_grad_scaler(self):
        config = tiny_config()
        model = AtomicTorchDecoder(config)
        optimizer = torch.optim.AdamW(model.parameters())
        scheduler = build_scheduler(optimizer, total_steps=2, warmup_steps=0, scheduler_type="linear")
        scaler = torch.amp.GradScaler("cpu", enabled=True)
        scaler_state = scaler.state_dict()
        scaler_state["scale"] = 1024.0
        scaler_state["_growth_tracker"] = 5
        scaler.load_state_dict(scaler_state)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "fp16.pt")
            save_training_checkpoint(
                path, model, optimizer, step=1, config=config,
                tokenizer_hash="a"*64, corpus_hash="b"*64,
                metrics={"loss": 1.0}, scheduler=scheduler, scaler=scaler,
                precision="fp16", scheduler_type="linear",
            )
            record = read_training_checkpoint(path)
            self.assertEqual(record["training"]["precision"], "fp16")
            self.assertFalse(record["corpus_verified"])
            self.assertEqual(record["payload"]["grad_scaler_state"]["scale"], 1024.0)

            restored_model = AtomicTorchDecoder(config)
            restored_optimizer = torch.optim.AdamW(restored_model.parameters())
            restored_scheduler = build_scheduler(restored_optimizer, total_steps=2, warmup_steps=0, scheduler_type="linear")
            restored_scaler = torch.amp.GradScaler("cpu", enabled=True)
            load_training_checkpoint(
                path, restored_model, restored_optimizer,
                tokenizer_hash="a"*64, corpus_hash="b"*64, config=config,
                device="cpu", scheduler=restored_scheduler, scaler=restored_scaler,
                training_config={
                    "precision": "fp16", "grad_accum_steps": 1, "warmup_steps": 0, "learning_rate": 0.0,
                    "scheduler_type": "linear", "max_grad_norm": 1.0,
                    "min_lr_ratio": 0.1, "grad_checkpointing": False,
                    "batch_size": 0, "sequence_length": config.context_length,
                    "learning_rate": 0.0, "total_steps": 2, "corpus_verified": False,
                },
            )
            restored_state = restored_scaler.state_dict()
            self.assertEqual(restored_state["scale"], 1024.0)
            self.assertEqual(restored_state["_growth_tracker"], 5)

            with self.assertRaisesRegex(ValueError, "resume_requires_grad_scaler"):
                load_training_checkpoint(path, restored_model, restored_optimizer,
                                         tokenizer_hash="a"*64, corpus_hash="b"*64,
                                         config=config, device="cpu", scheduler=restored_scheduler,
                                         training_config={
                                             "precision": "fp16", "grad_accum_steps": 1, "warmup_steps": 0, "learning_rate": 0.0,
                                             "scheduler_type": "linear", "max_grad_norm": 1.0,
                                             "min_lr_ratio": 0.1, "grad_checkpointing": False,
                                             "batch_size": 0, "sequence_length": config.context_length,
                                             "learning_rate": 0.0, "total_steps": 2, "corpus_verified": False,
                                         })
            with self.assertRaisesRegex(ValueError, "resume_training_config_mismatch:precision"):
                load_training_checkpoint(path, restored_model, restored_optimizer,
                                         tokenizer_hash="a"*64, corpus_hash="b"*64,
                                         config=config, device="cpu", scheduler=restored_scheduler,
                                         scaler=restored_scaler,
                                         training_config={
                                             "precision": "fp32", "grad_accum_steps": 1, "warmup_steps": 0, "learning_rate": 0.0,
                                             "scheduler_type": "linear", "max_grad_norm": 1.0,
                                             "min_lr_ratio": 0.1, "grad_checkpointing": False,
                                             "batch_size": 0, "sequence_length": config.context_length,
                                             "learning_rate": 0.0, "total_steps": 2, "corpus_verified": False,
                                         })

            no_scaler_path = os.path.join(td, "fp16-no-scaler-state.pt")
            save_training_checkpoint(
                no_scaler_path, model, optimizer, step=1, config=config,
                tokenizer_hash="a"*64, corpus_hash="b"*64,
                metrics={"loss": 1.0}, precision="fp16", scheduler_total_steps=2,
            )
            with self.assertRaisesRegex(ValueError, "resume_missing_grad_scaler_state"):
                load_training_checkpoint(no_scaler_path, restored_model, restored_optimizer,
                                         tokenizer_hash="a"*64, corpus_hash="b"*64,
                                         config=config, device="cpu", scaler=restored_scaler,
                                         training_config={
                                             "precision": "fp16", "grad_accum_steps": 1, "warmup_steps": 0, "learning_rate": 0.0,
                                             "scheduler_type": "cosine", "max_grad_norm": 1.0,
                                             "min_lr_ratio": 0.1, "grad_checkpointing": False,
                                             "batch_size": 0, "sequence_length": config.context_length,
                                             "learning_rate": 0.0, "total_steps": 2, "corpus_verified": False,
                                         })

            fp32_path = os.path.join(td, "fp32.pt")
            save_training_checkpoint(
                fp32_path, model, optimizer, step=1, config=config,
                tokenizer_hash="a"*64, corpus_hash="b"*64,
                metrics={"loss": 1.0}, precision="fp32", scheduler_total_steps=2,
            )
            with self.assertRaisesRegex(ValueError, "resume_grad_scaler_not_applicable"):
                load_training_checkpoint(fp32_path, restored_model, restored_optimizer,
                                         tokenizer_hash="a"*64, corpus_hash="b"*64,
                                         config=config, device="cpu", scaler=restored_scaler,
                                         training_config={
                                             "precision": "fp32", "grad_accum_steps": 1, "warmup_steps": 0, "learning_rate": 0.0,
                                             "scheduler_type": "cosine", "max_grad_norm": 1.0,
                                             "min_lr_ratio": 0.1, "grad_checkpointing": False,
                                             "batch_size": 0, "sequence_length": config.context_length,
                                             "learning_rate": 0.0, "total_steps": 2, "corpus_verified": False,
                                         })

    def test_public_save_cannot_mark_corpus_verified(self):
        config = tiny_config()
        model = AtomicTorchDecoder(config)
        optimizer = torch.optim.AdamW(model.parameters())
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "ckpt.pt")
            with self.assertRaisesRegex(ValueError, "save_training_checkpoint_cannot_mark_corpus_verified"):
                save_training_checkpoint(
                    path, model, optimizer, step=1, config=config,
                    tokenizer_hash="a"*64, corpus_hash="b"*64,
                    metrics={"loss": 1.0}, corpus_verified=True,
                )

    def test_checkpoint_digest_and_forbidden_lineage_are_rejected(self):
        texts = training_texts()
        tokenizer = make_tokenizer(texts)
        config = tiny_config(len(tokenizer))
        with tempfile.TemporaryDirectory() as td:
            result = train_native(config, tokenizer, texts, validation_texts(),
                                  output_dir=td, steps=1, batch_size=2, eval_interval=1,
                                  eval_batches=1, checkpoint_interval=1, device="cpu")
            checkpoint = os.path.join(td, "checkpoint-last.pt")
            with open(checkpoint, "r+b") as handle:
                handle.seek(0)
                first = handle.read(1)
                handle.seek(0)
                handle.write(bytes([first[0] ^ 0xFF]))
            with self.assertRaisesRegex(ValueError, "checkpoint_digest_mismatch"):
                read_training_checkpoint(checkpoint)

            good = os.path.join(td, "checkpoint-good.pt")
            optimizer = torch.optim.AdamW(result["model"].parameters())
            save_training_checkpoint(good, result["model"], optimizer, step=1, config=config,
                                     tokenizer_hash=tokenizer.hash(), corpus_hash="b"*64,
                                     metrics={"loss": 1.0})
            payload = torch.load(good, weights_only=True)
            payload["lineage"]["pretrained_weights_used"] = True
            torch.save(payload, good)
            with open(good, "rb") as handle:
                digest = hashlib.sha256(handle.read()).hexdigest()
            with open(manifest_path_for(good), encoding="utf-8") as handle:
                manifest = json.load(handle)
            manifest["checkpoint_sha256"] = digest
            manifest["lineage"] = payload["lineage"]
            with open(manifest_path_for(good), "w", encoding="utf-8") as handle:
                json.dump(manifest, handle)
            with self.assertRaisesRegex(ValueError, "checkpoint_contains_forbidden_model_lineage"):
                read_training_checkpoint(good)
            metadata_tamper = os.path.join(td, "checkpoint-metadata-tamper.pt")
            save_training_checkpoint(
                metadata_tamper, result["model"], optimizer, step=1, config=config,
                tokenizer_hash=tokenizer.hash(), corpus_hash="b"*64,
                metrics={"loss": 1.0},
            )
            with open(manifest_path_for(metadata_tamper), encoding="utf-8") as handle:
                metadata_manifest = json.load(handle)
            metadata_manifest["training"]["corpus_verified"] = True
            with open(manifest_path_for(metadata_tamper), "w", encoding="utf-8") as handle:
                json.dump(metadata_manifest, handle)
            with self.assertRaisesRegex(ValueError, "checkpoint_manifest_payload_mismatch:training"):
                read_training_checkpoint(metadata_tamper)


if __name__ == "__main__":
    unittest.main()
