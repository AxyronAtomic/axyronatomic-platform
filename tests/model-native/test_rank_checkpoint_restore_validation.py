"""Runtime guardrails for malformed NumPy RNG state during rank restore."""
import copy
import unittest

from atomic_native.rank_checkpoint_torch import restore_rank_local_rng


def valid_snapshot():
    return {
        "format": "atomic-rank-snapshot-v1",
        "rng": {
            "python_state": [3, [1, 2, 3], None],
            "numpy_state": {
                "algorithm": "MT19937",
                "keys": [1, 2, 3],
                "position": 0,
                "has_gauss": 0,
                "cached_gaussian": 0.0,
            },
            "torch_cpu_state": [1, 2, 3],
            "cuda_states": [],
        },
        "data_generator_state": [4, 5, 6],
    }


class RankCheckpointRestoreValidationTests(unittest.TestCase):
    def assert_rejected_before_framework_access(self, snapshot):
        class Forbidden:
            def __getattr__(self, name):
                raise AssertionError(f"framework_mutated_or_accessed:{name}")

        with self.assertRaisesRegex(ValueError, "rank_snapshot_numpy_rng_invalid"):
            restore_rank_local_rng(
                snapshot,
                data_generator=Forbidden(),
                torch_module=Forbidden(),
                numpy_module=Forbidden(),
                random_module=Forbidden(),
            )

    def test_rejects_numpy_rng_key_outside_uint32_range(self):
        snapshot = valid_snapshot()
        snapshot["rng"]["numpy_state"]["keys"][1] = 0x1_0000_0000
        self.assert_rejected_before_framework_access(snapshot)

    def test_rejects_boolean_or_non_integer_has_gauss_flag(self):
        for invalid in (True, 0.0, 1.0, "0"):
            with self.subTest(value=invalid):
                snapshot = copy.deepcopy(valid_snapshot())
                snapshot["rng"]["numpy_state"]["has_gauss"] = invalid
                self.assert_rejected_before_framework_access(snapshot)


if __name__ == "__main__":
    unittest.main()
