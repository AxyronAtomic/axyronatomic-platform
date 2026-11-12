import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native.rank_checkpoint_torch import (  # noqa: E402
    capture_rank_local_snapshot,
    restore_rank_local_rng,
    normalize_rank_stream_cursor,
    prepare_rank_local_restore,
)
from atomic_native.rank_checkpoint import validate_rank_snapshot_bundle  # noqa: E402


class FakeGenerator:
    def __init__(self, state=None):
        self.state = list(state or [7, 8, 9])

    def get_state(self):
        return list(self.state)

    def set_state(self, value):
        self.state = list(value)


class FakeRandom:
    def __init__(self):
        self.state = (3, (11, 12, 13), None)

    def getstate(self):
        return self.state

    def setstate(self, value):
        self.state = value


class FakeNumpyRandom:
    def __init__(self):
        self.state = ("MT19937", [1, 2, 3], 4, 0, 0.0)

    def get_state(self):
        return self.state

    def set_state(self, value):
        self.state = value


class FakeCuda:
    def __init__(self, enabled=False):
        self.enabled = enabled
        self.states = [[21, 22]]

    def is_available(self):
        return self.enabled

    def device_count(self):
        return len(self.states)

    def get_device_name(self, index):
        return "Fake GPU"

    def get_rng_state_all(self):
        return self.states

    def set_rng_state_all(self, values):
        self.states = [list(value) for value in values]


class FakeTorchRandom:
    def __init__(self):
        self.state = [31, 32, 33]

    def get_rng_state(self):
        return list(self.state)

    def set_rng_state(self, value):
        self.state = list(value)


class FakeTorch:
    uint8 = "uint8"

    def __init__(self, cuda_enabled=False):
        self.random = FakeTorchRandom()
        self.cuda = FakeCuda(cuda_enabled)

    @staticmethod
    def tensor(value, dtype=None, device=None):
        return list(value)


class FakeNumpy:
    uint32 = "uint32"

    def __init__(self):
        self.random = FakeNumpyRandom()

    @staticmethod
    def asarray(value, dtype=None):
        return list(value)


class RankCheckpointTorchAdapterTests(unittest.TestCase):
    def setUp(self):
        self.torch = FakeTorch()
        self.numpy = FakeNumpy()
        self.python_random = FakeRandom()
        self.generator = FakeGenerator()

    def capture(self, **overrides):
        args = {
            "step": 9,
            "rank": 0,
            "world_size": 1,
            "backend": "gloo",
            "strategy": "ddp",
            "topology_fingerprint": "a" * 64,
            "data_generator": self.generator,
            "torch_module": self.torch,
            "numpy_module": self.numpy,
            "random_module": self.python_random,
        }
        args.update(overrides)
        return capture_rank_local_snapshot(**args)

    def test_captures_all_rank_local_rng_and_generator_state(self):
        snapshot = self.capture()
        self.assertEqual(snapshot["rng"]["python_state"], [3, [11, 12, 13], None])
        self.assertEqual(snapshot["rng"]["torch_cpu_state"], [31, 32, 33])
        self.assertEqual(snapshot["rng"]["numpy_state"]["keys"], [1, 2, 3])
        self.assertEqual(snapshot["data_generator_state"], [7, 8, 9])
        self.assertEqual(snapshot["rank"], 0)

    def test_captured_snapshot_matches_versioned_bundle_schema(self):
        snapshot = self.capture()
        bundle = {
            "format": "atomic-rank-snapshot-v1",
            "step": snapshot["step"],
            "world_size": snapshot["world_size"],
            "backend": snapshot["backend"],
            "strategy": snapshot["strategy"],
            "topology_fingerprint": snapshot["topology_fingerprint"],
            "complete": True,
            "capture_protocol_version": 1,
            "snapshots": [snapshot],
        }
        self.assertEqual(validate_rank_snapshot_bundle(bundle)["snapshots"][0], snapshot)

    def test_restore_preparation_validates_rank_and_stream_before_mutation(self):
        snapshot = self.capture(stream_cursor={
            "source_fingerprint": "1" * 64,
            "stream_plan_hash": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
        })
        bundle = {
            "format": "atomic-rank-snapshot-v1",
            "step": 9,
            "world_size": 1,
            "backend": "gloo",
            "strategy": "ddp",
            "topology_fingerprint": "a" * 64,
            "complete": True,
            "capture_protocol_version": 1,
            "snapshots": [snapshot],
        }
        expected = {
            "source_fingerprint": "1" * 64,
            "stream_plan_hash": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
        }
        selected = prepare_rank_local_restore(
            bundle, rank=0, world_size=1, backend="gloo", strategy="ddp",
            topology_fingerprint="a" * 64, step=9, expected_stream_cursor=expected,
        )
        self.assertEqual(selected["rank"], 0)
        self.assertEqual(selected["stream_cursor"]["windows_consumed"], 17)

    def test_restore_preparation_rejects_malformed_python_rng(self):
        snapshot = self.capture()
        snapshot["rng"]["python_state"] = [3, "not-a-state", None]
        bundle = {
            "format": "atomic-rank-snapshot-v1", "step": 9, "world_size": 1,
            "backend": "gloo", "strategy": "ddp", "topology_fingerprint": "a" * 64,
            "complete": True, "capture_protocol_version": 1, "snapshots": [snapshot],
        }
        with self.assertRaisesRegex(ValueError, "rank_snapshot_python_rng_invalid"):
            prepare_rank_local_restore(
                bundle, rank=0, world_size=1, backend="gloo", strategy="ddp",
                topology_fingerprint="a" * 64, step=9,
            )

    def test_restore_preparation_rejects_malformed_cuda_rng(self):
        snapshot = self.capture()
        snapshot["rng"]["cuda_states"] = [{"device": "cuda:0:Fake GPU", "state": [256]}]
        bundle = {
            "format": "atomic-rank-snapshot-v1", "step": 9, "world_size": 1,
            "backend": "gloo", "strategy": "ddp", "topology_fingerprint": "a" * 64,
            "complete": True, "capture_protocol_version": 1, "snapshots": [snapshot],
        }
        with self.assertRaisesRegex(ValueError, "rank_snapshot_cuda_rng_invalid"):
            prepare_rank_local_restore(
                bundle, rank=0, world_size=1, backend="gloo", strategy="ddp",
                topology_fingerprint="a" * 64, step=9,
            )

    def test_restore_preparation_rejects_stream_mismatch(self):
        snapshot = self.capture(stream_cursor={
            "source_fingerprint": "1" * 64,
            "stream_plan_hash": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
        })
        bundle = {
            "format": "atomic-rank-snapshot-v1",
            "step": 9,
            "world_size": 1,
            "backend": "gloo",
            "strategy": "ddp",
            "topology_fingerprint": "a" * 64,
            "complete": True,
            "capture_protocol_version": 1,
            "snapshots": [snapshot],
        }
        expected = {
            "source_fingerprint": "f" * 64,
            "stream_plan_hash": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
        }
        with self.assertRaisesRegex(ValueError, "rank_snapshot_stream_identity_mismatch:source_fingerprint"):
            prepare_rank_local_restore(
                bundle, rank=0, world_size=1, backend="gloo", strategy="ddp",
                topology_fingerprint="a" * 64, step=9, expected_stream_cursor=expected,
            )

    def test_stream_cursor_maps_training_checkpoint_fields_to_bundle_schema(self):
        cursor = normalize_rank_stream_cursor({
            "source_fingerprint": "1" * 64,
            "stream_plan_sha256": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
            "rank": 0,
            "world_size": 2,
            "split": "train",
        })
        self.assertEqual(cursor, {
            "source_fingerprint": "1" * 64,
            "stream_plan_hash": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
        })

    def test_stream_cursor_rejects_missing_or_invalid_hashes(self):
        with self.assertRaisesRegex(ValueError, "rank_snapshot_stream_invalid:stream_plan_hash"):
            normalize_rank_stream_cursor({
                "source_fingerprint": "1" * 64,
                "tokenizer_hash": "3" * 64,
                "sequence_length": 2048,
                "windows_consumed": 17,
            })

    def test_streaming_snapshot_passes_complete_bundle_validator(self):
        snapshot = self.capture(stream_cursor={
            "source_fingerprint": "1" * 64,
            "stream_plan_sha256": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
            "rank": 0,
            "world_size": 1,
            "split": "train",
        })
        bundle = {
            "format": "atomic-rank-snapshot-v1",
            "step": snapshot["step"],
            "world_size": snapshot["world_size"],
            "backend": snapshot["backend"],
            "strategy": snapshot["strategy"],
            "topology_fingerprint": snapshot["topology_fingerprint"],
            "complete": True,
            "capture_protocol_version": 1,
            "snapshots": [snapshot],
        }
        self.assertEqual(validate_rank_snapshot_bundle(bundle)["snapshots"][0]["stream_cursor"]["stream_plan_hash"], "2" * 64)

    def test_captures_rank_local_cuda_device_identity_and_state(self):
        self.torch.cuda.enabled = True
        snapshot = self.capture()
        self.assertEqual(snapshot["rng"]["cuda_states"], [{
            "device": "cuda:0:Fake GPU",
            "state": [21, 22],
        }])

    def test_rejects_invalid_rank_topology(self):
        with self.assertRaisesRegex(ValueError, "rank_snapshot_invalid_world_size"):
            self.capture(rank=1, world_size=1)

    def test_restore_preparation_returns_deeply_detached_snapshot(self):
        snapshot = self.capture(torch_module=FakeTorch(cuda_enabled=True), stream_cursor={
            "source_fingerprint": "1" * 64,
            "stream_plan_hash": "2" * 64,
            "tokenizer_hash": "3" * 64,
            "sequence_length": 2048,
            "windows_consumed": 17,
        })
        bundle = {
            "format": "atomic-rank-snapshot-v1",
            "step": 9,
            "world_size": 1,
            "backend": "gloo",
            "strategy": "ddp",
            "topology_fingerprint": "a" * 64,
            "complete": True,
            "capture_protocol_version": 1,
            "snapshots": [snapshot],
        }
        prepared = prepare_rank_local_restore(
            bundle, rank=0, world_size=1, backend="gloo", strategy="ddp",
            topology_fingerprint="a" * 64, step=9,
            expected_stream_cursor=snapshot["stream_cursor"],
        )
        self.assertIsNot(prepared, snapshot)
        self.assertIsNot(prepared["rng"], snapshot["rng"])
        self.assertIsNot(prepared["rng"]["python_state"], snapshot["rng"]["python_state"])
        self.assertIsNot(prepared["stream_cursor"], snapshot["stream_cursor"])
        self.assertIsNot(prepared["rng"]["numpy_state"], snapshot["rng"]["numpy_state"])
        self.assertIsNot(prepared["rng"]["numpy_state"]["keys"], snapshot["rng"]["numpy_state"]["keys"])
        self.assertIsNot(prepared["rng"]["cuda_states"][0], snapshot["rng"]["cuda_states"][0])
        self.assertIsNot(prepared["rng"]["cuda_states"][0]["state"], snapshot["rng"]["cuda_states"][0]["state"])

        snapshot["rng"]["torch_cpu_state"][0] = 255
        snapshot["stream_cursor"]["windows_consumed"] = 999
        snapshot["rng"]["numpy_state"]["keys"][0] = 999
        snapshot["rng"]["cuda_states"][0]["state"][0] = 999
        self.assertEqual(prepared["rng"]["torch_cpu_state"][0], 31)
        self.assertEqual(prepared["stream_cursor"]["windows_consumed"], 17)
        self.assertEqual(prepared["rng"]["numpy_state"]["keys"][0], 1)
        self.assertEqual(prepared["rng"]["cuda_states"][0]["state"][0], 21)

        prepared["rng"]["numpy_state"]["keys"][1] = 777
        prepared["rng"]["cuda_states"][0]["state"][1] = 777
        prepared["data_generator_state"][0] = 0
        prepared["stream_cursor"]["windows_consumed"] = 888
        self.assertEqual(snapshot["data_generator_state"], [7, 8, 9])
        self.assertEqual(snapshot["stream_cursor"]["windows_consumed"], 999)
        self.assertEqual(snapshot["rng"]["numpy_state"]["keys"][1], 2)
        self.assertEqual(snapshot["rng"]["cuda_states"][0]["state"][1], 22)

    def test_restores_all_rank_local_rng_and_generator_state(self):
        snapshot = self.capture()
        self.python_random.state = (0, (1,), None)
        self.numpy.random.state = ("changed", [9], 0, 0, 0.0)
        self.torch.random.state = [0]
        self.generator.state = [0]
        restore_rank_local_rng(
            snapshot,
            data_generator=self.generator,
            torch_module=self.torch,
            numpy_module=self.numpy,
            random_module=self.python_random,
        )
        self.assertEqual(self.python_random.state, (3, (11, 12, 13), None))
        self.assertEqual(self.numpy.random.state[0], "MT19937")
        self.assertEqual(self.numpy.random.state[1], [1, 2, 3])
        self.assertEqual(self.torch.random.state, [31, 32, 33])
        self.assertEqual(self.generator.state, [7, 8, 9])

    def test_malformed_numpy_state_fails_before_any_rng_mutation(self):
        snapshot = self.capture()
        snapshot["rng"]["numpy_state"]["cached_gaussian"] = float("nan")
        before_python = self.python_random.state
        before_numpy = self.numpy.random.state
        before_torch = self.torch.random.state
        before_generator = self.generator.state
        with self.assertRaisesRegex(ValueError, "rank_snapshot_numpy_rng_invalid"):
            restore_rank_local_rng(
                snapshot,
                data_generator=self.generator,
                torch_module=self.torch,
                numpy_module=self.numpy,
                random_module=self.python_random,
            )
        self.assertEqual(self.python_random.state, before_python)
        self.assertEqual(self.numpy.random.state, before_numpy)
        self.assertEqual(self.torch.random.state, before_torch)
        self.assertEqual(self.generator.state, before_generator)

    def test_cuda_topology_mismatch_fails_before_any_rng_mutation(self):
        snapshot = self.capture()
        snapshot["rng"]["cuda_states"] = [{"device": "cuda:0:Different GPU", "state": [1]}]
        before_python = self.python_random.state
        before_numpy = self.numpy.random.state
        before_torch = self.torch.random.state
        before_generator = self.generator.state
        self.torch.cuda.enabled = True
        with self.assertRaisesRegex(ValueError, "rank_snapshot_cuda_topology_mismatch"):
            restore_rank_local_rng(
                snapshot,
                data_generator=self.generator,
                torch_module=self.torch,
                numpy_module=self.numpy,
                random_module=self.python_random,
            )
        self.assertEqual(self.python_random.state, before_python)
        self.assertEqual(self.numpy.random.state, before_numpy)
        self.assertEqual(self.torch.random.state, before_torch)
        self.assertEqual(self.generator.state, before_generator)


if __name__ == "__main__":
    unittest.main()
