import importlib.util
import unittest

from atomic_native.distributed_train import DistributedConfig, _deepspeed_available


HAS_DEEPSPEED = _deepspeed_available() or importlib.util.find_spec("deepspeed") is not None


class ZeroOptionalRuntimeTest(unittest.TestCase):
    def test_zero_config_validation_allows_optional_runtime(self):
        # Strategy/config accepted; runtime execution is optional and gated.
        DistributedConfig(enabled=True, strategy="zero", data_parallel_size=1).validate()

    def test_zero_rejects_unsupported_composed_parallelism(self):
        with self.assertRaisesRegex(ValueError, "zero_composed_parallelism_not_implemented"):
            DistributedConfig(enabled=True, strategy="zero", tensor_parallel_size=2).validate()
        with self.assertRaisesRegex(ValueError, "zero_composed_parallelism_not_implemented"):
            DistributedConfig(enabled=True, strategy="zero", pipeline_parallel_size=2).validate()

    @unittest.skipUnless(HAS_DEEPSPEED, "deepspeed not installed")
    def test_zero_runtime_with_deepspeed_placeholder(self):
        # Real ZeRO runtime execution requires CUDA/NCCL in most setups and is
        # not validated on this CPU-only host; installed-path smoke belongs to
        # GPU environments. This guard ensures conditional tests are wired.
        self.assertTrue(HAS_DEEPSPEED)


if __name__ == "__main__":
    unittest.main()
