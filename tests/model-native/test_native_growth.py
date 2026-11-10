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


if __name__ == "__main__":
    unittest.main()
