import copy
import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'training', 'native'))

from atomic_native.rank_checkpoint import (
    RANK_SNAPSHOT_FORMAT,
    validate_rank_snapshot_bundle,
    select_rank_snapshot,
)


def snapshot(rank=0, world_size=2, *, step=12, topology=None):
    return {
        "format": RANK_SNAPSHOT_FORMAT,
        "rank": rank,
        "step": step,
        "world_size": world_size,
        "backend": "gloo",
        "strategy": "ddp",
        "topology_fingerprint": topology or "a" * 64,
        "rng": {
            "python_state": [3, [1, 2, 3], None],
            "torch_cpu_state": [0, 1, 2, 255],
            "numpy_state": {
                "algorithm": "MT19937",
                "keys": [1, 2, 3],
            },
            "cuda_states": [],
        },
        "data_generator_state": [4, 5, 6],
        "stream_cursor": {
            "source_fingerprint": "b" * 64,
            "stream_plan_hash": "c" * 64,
            "tokenizer_hash": "d" * 64,
            "sequence_length": 1024,
            "windows_consumed": rank * 100,
        },
    }


def bundle():
    return {
        "format": RANK_SNAPSHOT_FORMAT,
        "step": 12,
        "world_size": 2,
        "backend": "gloo",
        "strategy": "ddp",
        "topology_fingerprint": "a" * 64,
        "capture_protocol_version": 1,
        "complete": True,
        "snapshots": [snapshot(0), snapshot(1)],
    }


class RankCheckpointSchemaTests(unittest.TestCase):
    def test_accepts_complete_rank_bundle(self):
        value = bundle()
        self.assertEqual(validate_rank_snapshot_bundle(value), value)

    def test_rejects_incomplete_capture_marker(self):
        value = bundle()
        value["complete"] = False
        with self.assertRaisesRegex(ValueError, "rank_bundle_incomplete_marker"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_unknown_schema(self):
        value = bundle()
        value["format"] = "future-format"
        with self.assertRaisesRegex(ValueError, "rank_bundle_unknown_format"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_missing_rank(self):
        value = bundle()
        value["snapshots"].pop()
        with self.assertRaisesRegex(ValueError, "rank_bundle_incomplete_coverage"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_duplicate_rank(self):
        value = bundle()
        value["snapshots"][1]["rank"] = 0
        with self.assertRaisesRegex(ValueError, "rank_bundle_duplicate_rank"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_topology_or_step_disagreement(self):
        for field, replacement in (("step", 13), ("topology_fingerprint", "e" * 64)):
            value = bundle()
            value["snapshots"][1][field] = replacement
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, f"rank_snapshot_mismatch:{field}"):
                validate_rank_snapshot_bundle(value)

    def test_rejects_missing_rank_local_generator_state(self):
        value = bundle()
        value["snapshots"][1].pop("data_generator_state")
        with self.assertRaisesRegex(ValueError, "rank_snapshot_data_generator_missing"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_invalid_rng_bytes_and_cuda_identity(self):
        value = bundle()
        value["snapshots"][0]["rng"]["torch_cpu_state"] = [0, 256]
        with self.assertRaisesRegex(ValueError, "rank_snapshot_torch_cpu_rng_missing"):
            validate_rank_snapshot_bundle(value)
        value = bundle()
        value["snapshots"][0]["rng"]["cuda_states"] = [
            {"device": "cuda:0", "state": [1]},
            {"device": "cuda:0", "state": [2]},
        ]
        with self.assertRaisesRegex(ValueError, "rank_snapshot_cuda_device_invalid"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_incompatible_stream_fingerprints_and_cursors(self):
        value = bundle()
        value["snapshots"][1]["stream_cursor"]["source_fingerprint"] = "f" * 64
        # Each rank may have a different consumed-window cursor, but all must
        # refer to the same immutable source and stream plan.
        with self.assertRaisesRegex(ValueError, "rank_bundle_stream_identity_mismatch"):
            validate_rank_snapshot_bundle(value)
        value = bundle()
        value["snapshots"][0]["stream_cursor"]["windows_consumed"] = -1
        with self.assertRaisesRegex(ValueError, "rank_snapshot_stream_invalid:windows_consumed"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_missing_numpy_rng_state(self):
        value = bundle()
        value["snapshots"][0]["rng"]["numpy_state"] = None
        with self.assertRaisesRegex(ValueError, "rank_snapshot_numpy_rng_missing"):
            validate_rank_snapshot_bundle(value)

    def test_rejects_malformed_python_rng_state(self):
        for malformed in ([3, [1, 2]], [True, [1, 2, 3], None], [3, [], None], [3, [1, -1], None]):
            value = bundle()
            value["snapshots"][0]["rng"]["python_state"] = malformed
            with self.subTest(malformed=malformed), self.assertRaisesRegex(
                ValueError, "rank_snapshot_python_rng_invalid"
            ):
                validate_rank_snapshot_bundle(value)

    def test_selects_only_exact_runtime_rank_snapshot(self):
        value = bundle()
        selected = select_rank_snapshot(
            value, rank=1, world_size=2, backend="gloo", strategy="ddp",
            topology_fingerprint="a" * 64, step=12,
        )
        self.assertEqual(selected["rank"], 1)

    def test_selects_rank_by_identity_when_snapshot_array_is_reordered(self):
        value = bundle()
        value["snapshots"].reverse()
        selected = select_rank_snapshot(
            value, rank=0, world_size=2, backend="gloo", strategy="ddp",
            topology_fingerprint="a" * 64, step=12,
        )
        self.assertEqual(selected["rank"], 0)
        self.assertEqual(selected["stream_cursor"]["windows_consumed"], 0)

    def test_rejects_runtime_topology_step_and_rank_mismatch(self):
        cases = [
            ({"world_size": 3}, "world_size"),
            ({"backend": "nccl"}, "backend"),
            ({"strategy": "fsdp"}, "strategy"),
            ({"topology_fingerprint": "f" * 64}, "topology_fingerprint"),
            ({"step": 13}, "step"),
            ({"rank": 2}, "invalid_rank"),
        ]
        for overrides, expected in cases:
            args = {
                "rank": 0, "world_size": 2, "backend": "gloo", "strategy": "ddp",
                "topology_fingerprint": "a" * 64, "step": 12,
            }
            args.update(overrides)
            with self.subTest(overrides=overrides), self.assertRaisesRegex(
                ValueError, f"rank_bundle_runtime_.*{expected}" if expected != "invalid_rank"
                else "rank_bundle_runtime_invalid_rank"
            ):
                select_rank_snapshot(bundle(), **args)

    def test_runtime_selector_rejects_malformed_expected_identity_types(self):
        cases = [
            ({"rank": True}, "rank_bundle_runtime_invalid_rank"),
            ({"world_size": True}, "rank_bundle_runtime_invalid_world_size"),
            ({"step": True}, "rank_bundle_runtime_invalid_step"),
            ({"backend": ""}, "rank_bundle_runtime_invalid_backend"),
            ({"strategy": ""}, "rank_bundle_runtime_invalid_strategy"),
            ({"topology_fingerprint": "not-a-sha256"}, "rank_bundle_runtime_invalid_topology_fingerprint"),
        ]
        for overrides, expected in cases:
            args = {
                "rank": 0, "world_size": 2, "backend": "gloo", "strategy": "ddp",
                "topology_fingerprint": "a" * 64, "step": 12,
            }
            args.update(overrides)
            with self.subTest(overrides=overrides), self.assertRaisesRegex(ValueError, expected):
                select_rank_snapshot(bundle(), **args)

    def test_validation_does_not_mutate_input(self):
        value = bundle()
        before = copy.deepcopy(value)
        validate_rank_snapshot_bundle(value)
        self.assertEqual(value, before)


if __name__ == "__main__":
    unittest.main()
