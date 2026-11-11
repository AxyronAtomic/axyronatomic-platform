import unittest

import torch

from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder
from atomic_native.growth import grow_native_model


class NativeGrowthTests(unittest.TestCase):
    def setUp(self):
        self.config = AtomicModelConfig(
            vocab_size=300,
            context_length=16,
            n_layers=2,
            d_model=32,
            n_heads=4,
            d_ff=64,
            dropout=0.0,
            seed=123,
        )
        self.model = AtomicTorchDecoder(self.config).eval()
        self.assertEqual(self.config.model_name, "AXYRON ATOMIC — Autonomous Evolution Engine")
        self.tokens = torch.randint(0, self.config.vocab_size, (2, 12))

    def test_depth_growth_preserves_existing_function_and_weights(self):
        with torch.no_grad():
            before, _ = self.model(self.tokens)
        grown, manifest = grow_native_model(self.model, new_n_layers=4)
        with torch.no_grad():
            after, _ = grown(self.tokens)

        self.assertTrue(torch.equal(self.model.blocks[0].attn.qkv.weight,
                                    grown.blocks[0].attn.qkv.weight))
        self.assertTrue(torch.allclose(before, after, atol=1e-6, rtol=1e-6))
        self.assertEqual(grown.config.n_layers, 4)
        self.assertGreater(grown.parameter_count(), self.model.parameter_count())
        self.assertEqual(manifest["model_name"], "AXYRON ATOMIC — Autonomous Evolution Engine")
        self.assertTrue(manifest["existing_context_function_preserved_at_initialization"])
        self.assertFalse(manifest["optimizer_state_migrated"])

    def test_context_growth_preserves_old_positions_and_accepts_longer_input(self):
        grown, manifest = grow_native_model(self.model, new_context_length=32)
        self.assertTrue(torch.equal(
            self.model.position_embedding.weight,
            grown.position_embedding.weight[:16],
        ))
        with torch.no_grad():
            old_logits, _ = self.model(self.tokens)
            grown_old_logits, _ = grown(self.tokens)
            long_logits, _ = grown(torch.randint(0, 300, (1, 32)))
        self.assertTrue(torch.allclose(old_logits, grown_old_logits, atol=1e-6, rtol=1e-6))
        self.assertEqual(long_logits.shape, (1, 32, 300))
        self.assertEqual(manifest["new_context_length"], 32)

    def test_combined_growth_adds_layers_and_context(self):
        grown, manifest = grow_native_model(
            self.model, new_context_length=24, new_n_layers=3, seed=999
        )
        self.assertEqual(grown.config.context_length, 24)
        self.assertEqual(grown.config.n_layers, 3)
        self.assertEqual(manifest["seed"], 999)
        self.assertGreater(manifest["added_parameters"], 0)

    def test_growth_rejects_shrink_and_noop(self):
        with self.assertRaisesRegex(ValueError, "must_not_shrink"):
            grow_native_model(self.model, new_context_length=8)
        with self.assertRaisesRegex(ValueError, "must_not_shrink"):
            grow_native_model(self.model, new_n_layers=1)
        with self.assertRaisesRegex(ValueError, "must_increase"):
            grow_native_model(self.model, new_context_length=16, new_n_layers=2)


    def test_growth_checkpoint_preserves_lineage_and_resets_optimizer(self):
        import os
        import tempfile
        from atomic_native.growth import save_growth_checkpoint
        from atomic_native.torch_train import (
            read_training_checkpoint, save_training_checkpoint, load_training_checkpoint
        )

        with tempfile.TemporaryDirectory() as td:
            parent_path = os.path.join(td, "parent.pt")
            grown_path = os.path.join(td, "grown.pt")
            parent_optimizer = torch.optim.AdamW(self.model.parameters(), lr=1e-3)
            save_training_checkpoint(
                parent_path, self.model, parent_optimizer, step=7, config=self.config,
                tokenizer_hash="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", corpus_hash="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                metrics={"validation_loss": 4.2},
            )
            parent_before = read_training_checkpoint(parent_path)["checkpoint_sha256"]
            grown, manifest = grow_native_model(
                self.model, new_context_length=24, new_n_layers=3
            )
            saved = save_growth_checkpoint(parent_path, grown_path, grown, manifest)
            child = read_training_checkpoint(grown_path)

            self.assertTrue(saved["integrity_verified"])
            self.assertEqual(saved["step"], 7)
            self.assertEqual(saved["parent_checkpoint_sha256"], parent_before)
            self.assertTrue(saved["optimizer_state_reset"])
            self.assertTrue(child["payload"]["growth"]["requires_new_training_stage"])
            self.assertEqual(child["payload"]["growth"]["parent_checkpoint_sha256"], parent_before)
            self.assertEqual(read_training_checkpoint(parent_path)["checkpoint_sha256"], parent_before)

            optimizer = torch.optim.AdamW(grown.parameters(), lr=1e-3)
            resumed_step, _, recovery = load_training_checkpoint(
                grown_path, grown, optimizer, tokenizer_hash="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                corpus_hash="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", config=grown.config, device="cpu",
                allow_legacy_incomplete=True, strict_resume=False,
            )
            self.assertEqual(resumed_step, 7)
            self.assertEqual(len(optimizer.state), 0)

    def test_growth_checkpoint_rejects_parent_overwrite(self):
        import os
        import tempfile
        from atomic_native.growth import save_growth_checkpoint
        from atomic_native.torch_train import save_training_checkpoint

        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "parent.pt")
            optimizer = torch.optim.AdamW(self.model.parameters(), lr=1e-3)
            save_training_checkpoint(
                path, self.model, optimizer, step=1, config=self.config,
                tokenizer_hash="a"*64, corpus_hash="b"*64, metrics={},
            )
            grown, manifest = grow_native_model(self.model, new_context_length=20)
            with self.assertRaisesRegex(ValueError, "must_not_overwrite_parent"):
                save_growth_checkpoint(path, path, grown, manifest)


    def test_growth_checkpoint_never_overwrites_existing_destination(self):
        import os
        import tempfile
        from atomic_native.growth import save_growth_checkpoint
        from atomic_native.torch_train import save_training_checkpoint

        with tempfile.TemporaryDirectory() as td:
            parent_path = os.path.join(td, "parent.pt")
            child_path = os.path.join(td, "child.pt")
            optimizer = torch.optim.AdamW(self.model.parameters(), lr=1e-3)
            save_training_checkpoint(
                parent_path, self.model, optimizer, step=1, config=self.config,
                tokenizer_hash="a"*64, corpus_hash="b"*64, metrics={},
            )
            with open(child_path, "wb") as child:
                child.write(b"preserve-existing-artifact")
            grown, manifest = grow_native_model(self.model, new_context_length=20)
            with self.assertRaisesRegex(FileExistsError, "destination_exists"):
                save_growth_checkpoint(parent_path, child_path, grown, manifest)
            with open(child_path, "rb") as child:
                self.assertEqual(child.read(), b"preserve-existing-artifact")
            self.assertFalse(os.path.exists(child_path + ".manifest.json"))


    def test_growth_checkpoint_rejects_tampered_manifest_provenance(self):
        import copy
        import os
        import tempfile
        from atomic_native.growth import save_growth_checkpoint
        from atomic_native.torch_train import save_training_checkpoint

        with tempfile.TemporaryDirectory() as td:
            parent_path = os.path.join(td, "parent.pt")
            optimizer = torch.optim.AdamW(self.model.parameters(), lr=1e-3)
            save_training_checkpoint(
                parent_path, self.model, optimizer, step=2, config=self.config,
                tokenizer_hash="a"*64, corpus_hash="b"*64, metrics={},
            )
            grown, manifest = grow_native_model(self.model, new_context_length=20, new_n_layers=3)
            corruptions = (
                ("child_config_sha256", "0" * 64),
                ("model_name", "AXYRON ATOMIC 2"),
                ("added_parameters", manifest["added_parameters"] + 1),
                ("new_layer_count", manifest["new_layer_count"] + 1),
                ("existing_context_function_preserved_at_initialization", False),
            )
            for index, (key, value) in enumerate(corruptions):
                with self.subTest(field=key):
                    damaged = copy.deepcopy(manifest)
                    damaged[key] = value
                    output = os.path.join(td, f"child-{index}.pt")
                    with self.assertRaises(ValueError):
                        save_growth_checkpoint(parent_path, output, grown, damaged)
                    self.assertFalse(os.path.exists(output))


    def _assert_params_unchanged(self, before, after, prefix_filter=None):
        for name, p in before.items():
            if prefix_filter and not prefix_filter(name):
                continue
            self.assertTrue(name in after, name)
            self.assertTrue(torch.equal(p, after[name]), name)

    def test_moe_depth_growth_routed_and_shared_zero_residual_preserves_function(self):
        cfg = AtomicModelConfig(
            vocab_size=64, context_length=8, max_context_length=16,
            n_layers=2, d_model=32, n_heads=4, n_kv_heads=2, d_ff=64,
            dropout=0.0, seed=7, position_encoding='rope', norm_type='rmsnorm',
            mlp_type='swiglu', tie_embeddings=True,
            n_routed_experts=4, n_shared_experts=1, n_activated_experts=2,
        )
        model = AtomicTorchDecoder(cfg).eval()
        tokens = torch.randint(0, cfg.vocab_size, (2, 8))
        before_state = {k: v.detach().clone() for k, v in model.state_dict().items()}
        with torch.no_grad():
            out_before, _ = model(tokens)
            out_before2, _ = model(tokens)
        self.assertTrue(torch.allclose(out_before, out_before2))
        grown, manifest = grow_native_model(model, new_n_layers=3)
        grown.eval()
        with torch.no_grad():
            out_after, _ = grown(tokens)
        self.assertEqual(grown.config.n_layers, 3)
        self.assertEqual(manifest["model_name"], "AXYRON ATOMIC — Autonomous Evolution Engine")
        self.assertTrue(manifest["new_layers_zero_residual_initialized"])
        self.assertTrue(manifest["existing_context_function_preserved_at_initialization"])
        self.assertTrue(torch.allclose(out_before, out_after, atol=1e-6, rtol=1e-6))
        # existing tensors unchanged (including router, routed/shared experts, attention, norms, embeddings)
        for name, p in before_state.items():
            self.assertTrue(torch.equal(p, grown.state_dict()[name]), name)
        # added block is residual identity via output projections
        new_block = grown.blocks[2]
        self.assertTrue(torch.all(new_block.attn.proj.weight == 0))
        ff = new_block.ff
        self.assertTrue(hasattr(ff, "routed_experts") and hasattr(ff, "shared_experts"))
        self.assertEqual(len(ff.routed_experts), 4)
        self.assertEqual(len(ff.shared_experts), 1)
        for expert in list(ff.routed_experts) + list(ff.shared_experts):
            self.assertTrue(torch.all(expert.down.weight == 0))
        # router/top-k/config intact
        self.assertEqual(ff.n_routed_experts, 4)
        self.assertEqual(ff.n_shared_experts, 1)
        self.assertEqual(ff.n_activated_experts, 2)
        self.assertEqual(tuple(ff.router.weight.shape), (4, 32))
        # parameter accounting
        self.assertEqual(grown.parameter_count(), sum(p.numel() for p in grown.parameters()))
        self.assertEqual(grown.config.parameter_count(), grown.parameter_count())
        self.assertGreater(grown.parameter_count(), model.parameter_count())
        self.assertEqual(manifest["old_parameter_count"], model.parameter_count())
        self.assertEqual(manifest["new_parameter_count"], grown.parameter_count())
        self.assertEqual(manifest["added_parameters"], grown.parameter_count() - model.parameter_count())

    def test_moe_growth_forward_backward_and_context(self):
        cfg = AtomicModelConfig(
            vocab_size=64, context_length=8, max_context_length=16,
            n_layers=2, d_model=32, n_heads=4, n_kv_heads=2, d_ff=64,
            dropout=0.0, seed=11, position_encoding='rope', norm_type='rmsnorm',
            mlp_type='swiglu', tie_embeddings=True,
            n_routed_experts=4, n_shared_experts=2, n_activated_experts=2,
        )
        model = AtomicTorchDecoder(cfg).eval()
        tokens = torch.randint(0, cfg.vocab_size, (2, 8))
        grown, manifest = grow_native_model(model, new_n_layers=3, new_context_length=12)
        grown.train()
        x = torch.randint(0, cfg.vocab_size, (2, 12))
        y = torch.randint(0, cfg.vocab_size, (2, 12))
        logits, loss = grown(x, y)
        self.assertEqual(tuple(logits.shape), (2, 12, 64))
        self.assertTrue(torch.isfinite(loss).all())
        total = loss + (grown.last_aux_loss if grown.last_aux_loss is not None else 0)
        total.backward()
        grads = [p.grad for p in grown.parameters() if p.grad is not None]
        self.assertTrue(any(g.abs().sum().item() > 0 for g in grads))
        self.assertEqual(manifest["new_context_length"], 12)
        self.assertEqual(grown.config.n_layers, 3)
        ff = grown.blocks[2].ff
        self.assertEqual(len(ff.shared_experts), 2)
        self.assertEqual(len(ff.routed_experts), 4)

    def test_dense_growth_still_zero_residual(self):
        cfg = AtomicModelConfig(
            vocab_size=64, context_length=8, n_layers=2, d_model=32, n_heads=4, d_ff=64,
            dropout=0.0, seed=5, position_encoding='learned', norm_type='layernorm',
            mlp_type='gelu', tie_embeddings=False,
        )
        model = AtomicTorchDecoder(cfg).eval()
        tokens = torch.randint(0, cfg.vocab_size, (2, 8))
        with torch.no_grad():
            before, _ = model(tokens)
        grown, manifest = grow_native_model(model, new_n_layers=3)
        grown.eval()
        with torch.no_grad():
            after, _ = grown(tokens)
        self.assertTrue(torch.allclose(before, after, atol=1e-6, rtol=1e-6))
        self.assertTrue(torch.all(grown.blocks[2].attn.proj.weight == 0))
        self.assertTrue(torch.all(grown.blocks[2].ff[2].weight == 0))


if __name__ == "__main__":
    unittest.main()
