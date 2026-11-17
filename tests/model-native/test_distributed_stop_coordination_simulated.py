from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch
import torch.distributed as dist
import torch.multiprocessing as mp


def _worker(rank, world_size, init_file, result_dir):
    dist.init_process_group(
        backend="gloo", init_method=f"file://{init_file}",
        rank=int(rank), world_size=int(world_size),
    )
    try:
        from atomic_native.distributed_train import all_gather_objects, any_rank_true

        peer_requested_stop = any_rank_true(rank == 1)
        budget_controller_raised_here = any_rank_true(rank == 0)
        reason_box = ["session_budget_preventive_limit_reached" if rank == 0 else None]
        dist.broadcast_object_list(reason_box, src=0)
        gathered = all_gather_objects({"rank": int(rank), "ok": True})
        payload = {
            "rank": int(rank),
            "peer_requested_stop": bool(peer_requested_stop),
            "budget_controller_raised_here": bool(budget_controller_raised_here),
            "reason": reason_box[0],
            "gathered_ranks": sorted(item["rank"] for item in gathered),
        }
        with open(os.path.join(result_dir, f"result-{rank}.json"), "w", encoding="utf-8") as handle:
            json.dump(payload, handle)
        dist.barrier()
    finally:
        dist.destroy_process_group()


class DistributedStopCoordinationSimulatedTests(unittest.TestCase):
    def test_any_rank_stop_and_reason_broadcast_are_collective_on_gloo(self):
        with tempfile.TemporaryDirectory() as td:
            mp.spawn(_worker, args=(2, os.path.join(td, "init"), td), nprocs=2, join=True)
            with open(os.path.join(td, "result-0.json"), encoding="utf-8") as handle:
                rank0 = json.load(handle)
            with open(os.path.join(td, "result-1.json"), encoding="utf-8") as handle:
                rank1 = json.load(handle)
        for result in (rank0, rank1):
            self.assertTrue(result["peer_requested_stop"])
            self.assertTrue(result["budget_controller_raised_here"])
            self.assertEqual(result["reason"], "session_budget_preventive_limit_reached")
            self.assertEqual(result["gathered_ranks"], [0, 1])




class _FakeDistributedState:
    rank = 0
    world_size = 2
    is_distributed = True


class DistributedStopGuardUnitTests(unittest.TestCase):
    def setUp(self):
        from atomic_native import torch_train
        from unittest import mock

        self.torch_train = torch_train
        self.mock = mock

    def _call(self, **patches):
        from contextlib import ExitStack

        with ExitStack() as stack:
            stack.enter_context(self.mock.patch.object(
                self.torch_train.dist, "is_available", return_value=True))
            stack.enter_context(self.mock.patch.object(
                self.torch_train.dist, "is_initialized", return_value=True))
            for name, kwargs in patches.items():
                stack.enter_context(self.mock.patch.object(self.torch_train, name, **kwargs))
            with tempfile.TemporaryDirectory() as output_dir:
                return self.torch_train._collective_authorize_training_start(
                    output_dir, allow_resume_after_preventive_stop=False,
                    override_reference=None, distributed_state=_FakeDistributedState(),
                    context="unit",
                )

    def test_peer_rank_stop_blocks_every_rank(self):
        with self.assertRaisesRegex(
            __import__("atomic_native.preventive_stop", fromlist=["PreventiveStopError"]).PreventiveStopError,
            "training_stopped_preventive_resume_blocked:peer_reason",
        ):
            self._call(
                any_rank_true={"return_value": True},
                all_gather_objects={"return_value": [None, "training_stopped_preventive_resume_blocked:peer_reason"]},
            )

    def test_collective_communication_failure_fails_closed(self):
        with self.assertRaisesRegex(
            RuntimeError, "preventive_stop_coordination_failed:RuntimeError:nccl timeout"
        ):
            self._call(
                any_rank_true={"return_value": True},
                all_gather_objects={"side_effect": RuntimeError("nccl timeout")},
            )

    def test_rank_authorization_exception_blocks_instead_of_continuing(self):
        from atomic_native.preventive_stop import PreventiveStopError

        with self.assertRaisesRegex(
            PreventiveStopError, "budget_state_unreadable"
        ):
            self._call(
                authorize_training_start={"side_effect": PreventiveStopError("budget_state_unreadable")},
                any_rank_true={"return_value": True},
                all_gather_objects={"return_value": [None, "budget_state_unreadable"]},
            )


if __name__ == "__main__":
    unittest.main()
