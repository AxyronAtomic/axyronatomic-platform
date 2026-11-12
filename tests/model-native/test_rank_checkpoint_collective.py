import copy
import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'training', 'native'))

from atomic_native.rank_checkpoint_collective import assemble_rank_snapshot_bundle


def snapshot(rank):
    return {
        "format": "atomic-rank-snapshot-v1",
        "step": 9,
        "rank": rank,
        "world_size": 2,
        "backend": "gloo",
        "strategy": "ddp",
        "topology_fingerprint": "a" * 64,
        "rng": {
            "python_state": [3, [1, 2, 3], None],
            "torch_cpu_state": [1, 2, 3],
            "numpy_state": {"algorithm": "MT19937", "keys": [1, 2, 3]},
            "cuda_states": [],
        },
        "data_generator_state": [4, 5, 6],
        "stream_cursor": {
            "source_fingerprint": "b" * 64,
            "stream_plan_hash": "c" * 64,
            "tokenizer_hash": "d" * 64,
            "sequence_length": 512,
            "windows_consumed": rank * 17,
        },
    }


def assemble(local_capture, gathered):
    return assemble_rank_snapshot_bundle(
        capture=local_capture,
        gather=lambda envelope: gathered(envelope),
        step=9,
        rank=0,
        world_size=2,
        backend="gloo",
        strategy="ddp",
        topology_fingerprint="a" * 64,
    )


class RankCheckpointCollectiveTests(unittest.TestCase):
    def test_assembles_sorted_complete_bundle(self):
        result = assemble(lambda: snapshot(0), lambda local: [{"rank": 1, "ok": True, "snapshot": snapshot(1), "error": None}, local])
        self.assertTrue(result["complete"])
        self.assertEqual([item["rank"] for item in result["snapshots"]], [0, 1])

    def test_capture_failure_is_broadcast_and_fails_closed(self):
        def fail():
            raise RuntimeError("capture exploded")
        peers = {"rank": 1, "ok": False, "snapshot": None, "error": "RuntimeError:peer failed"}
        with self.assertRaisesRegex(ValueError, "rank_checkpoint_capture_failed"):
            assemble(fail, lambda local: [local, peers])

    def test_rejects_missing_or_duplicate_rank_envelopes(self):
        with self.assertRaisesRegex(ValueError, "rank_checkpoint_collective_coverage_mismatch"):
            assemble(lambda: snapshot(0), lambda local: [local])
        duplicate = {"rank": 0, "ok": True, "snapshot": snapshot(0), "error": None}
        with self.assertRaisesRegex(ValueError, "rank_checkpoint_collective_rank_mismatch"):
            assemble(lambda: snapshot(0), lambda local: [local, duplicate])

    def test_rejects_invalid_snapshot_before_return(self):
        invalid = snapshot(1)
        invalid["data_generator_state"] = []
        with self.assertRaisesRegex(ValueError, "rank_snapshot_data_generator_missing"):
            assemble(lambda: snapshot(0), lambda local: [local, {
                "rank": 1, "ok": True, "snapshot": invalid, "error": None,
            }])

    def test_capture_failure_envelope_still_enters_gather(self):
        calls = []
        def fail():
            raise ValueError("bad local state")
        def gather(envelope):
            calls.append(envelope)
            peer = {"rank": 1, "ok": True, "snapshot": snapshot(1), "error": None}
            return [envelope, peer]
        with self.assertRaisesRegex(ValueError, "rank_checkpoint_capture_failed"):
            assemble(fail, gather)
        self.assertEqual(len(calls), 1)
        self.assertFalse(calls[0]["ok"])


if __name__ == "__main__":
    unittest.main()
