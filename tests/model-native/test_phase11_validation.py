import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import AtomicModelConfig


class NativeConfigValidationTests(unittest.TestCase):
    def test_zero_seed_is_valid_and_reproducible_config_input(self):
        config = AtomicModelConfig(seed=0)
        config.validate()
        self.assertTrue(config.config_hash())

    def test_dropout_must_be_in_half_open_unit_interval(self):
        for value in (-0.01, 1.0, 1.5):
            with self.subTest(dropout=value):
                with self.assertRaisesRegex(ValueError, "invalid_dropout"):
                    AtomicModelConfig(dropout=value).validate()

    def test_non_finite_dropout_is_rejected(self):
        for value in (float("nan"), float("inf")):
            with self.subTest(dropout=value):
                with self.assertRaisesRegex(ValueError, "invalid_dropout"):
                    AtomicModelConfig(dropout=value).validate()


try:
    import torch
    from atomic_native.torch_model import AtomicTorchDecoder

    class NativeGenerationValidationTests(unittest.TestCase):
        def setUp(self):
            self.model = AtomicTorchDecoder(
                AtomicModelConfig(vocab_size=260, context_length=8, n_layers=1,
                                  d_model=16, n_heads=2, d_ff=32)
            )
            self.ids = torch.tensor([[1, 2, 3]], dtype=torch.long)

        def test_rejects_invalid_sampling_arguments(self):
            for kwargs, error in (
                ({"top_k": -1}, "top_k_must_be_positive_integer"),
                ({"top_k": 0}, "top_k_must_be_positive_integer"),
                ({"temperature": 0}, "temperature_must_be_finite_and_positive"),
                ({"temperature": float("nan")}, "temperature_must_be_finite_and_positive"),
                ({"max_new_tokens": -1}, "max_new_tokens_must_be_nonnegative_integer"),
            ):
                with self.subTest(kwargs=kwargs):
                    with self.assertRaisesRegex(ValueError, error):
                        self.model.generate(self.ids, **kwargs)

        def test_valid_top_k_generation(self):
            output = self.model.generate(self.ids, max_new_tokens=2, top_k=5)
            self.assertEqual(tuple(output.shape), (1, 5))

        def test_rejects_mismatched_targets(self):
            with self.assertRaisesRegex(ValueError, "targets_shape_must_match_input_ids"):
                self.model(self.ids, torch.ones((1, 2), dtype=torch.long))
except ImportError:
    pass


if __name__ == "__main__":
    unittest.main()
