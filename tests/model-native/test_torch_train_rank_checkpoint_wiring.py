"""Source-level guardrails for rank snapshot checkpoint wiring.

These tests verify call ordering and fail-closed resume policy only. They do
not exercise torch.distributed collectives or prove crash-safe resume.
"""
import ast
import pathlib
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / "training" / "native" / "atomic_native" / "torch_train.py"
TEXT = SOURCE.read_text(encoding="utf-8")
TREE = ast.parse(TEXT)


def find_function(name, parent= TREE):
    for node in ast.walk(parent):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == name:
            return node
    raise AssertionError(f"function_not_found:{name}")


def call_names(node):
    return [
        item.func.id if isinstance(item.func, ast.Name)
        else item.func.attr if isinstance(item.func, ast.Attribute)
        else ""
        for item in ast.walk(node) if isinstance(item, ast.Call)
    ]


class RankCheckpointWiringTests(unittest.TestCase):
    def test_capture_gather_and_bundle_validation_are_wired_in_order(self):
        train = find_function("_train_native_impl")
        save = find_function("save_checkpoint", train)
        source = ast.get_source_segment(TEXT, save)
        positions = [
            source.index("capture_rank_local_snapshot"),
            source.index("all_gather_objects"),
            source.index("validate_rank_snapshot_bundle"),
            source.index("gather_full_state_dict"),
        ]
        self.assertEqual(positions, sorted(positions))

    def test_rank_local_capture_errors_are_reported_through_the_collective(self):
        save = find_function("save_checkpoint", find_function("_train_native_impl"))
        source = ast.get_source_segment(TEXT, save)
        self.assertIn("gathered_capture_results", source)
        self.assertIn("capture_failures", source)
        self.assertIn("rank_snapshot_capture_failed", source)

    def test_distributed_optimizer_authorization_failure_is_collective_before_step(self):
        train = find_function("_train_native_impl")
        source = ast.get_source_segment(TEXT, train)
        revalidate = source.index("authorization_revalidator()")
        collective = source.index("optimizer_authorization_statuses = all_gather_objects")
        failure_guard = source.index("optimizer_authorization_revalidation_failed")
        optimizer_step = source.index("optimizer.step()")
        scaler_step = source.index("scaler.step(optimizer)")
        self.assertLess(revalidate, collective)
        self.assertLess(collective, failure_guard)
        self.assertLess(failure_guard, min(optimizer_step, scaler_step))
        self.assertIn("distributed_state.is_distributed", source[revalidate:failure_guard])

    def test_authorization_is_revalidated_after_state_gather_before_checkpoint_publish(self):
        save = find_function("save_checkpoint", find_function("_train_native_impl"))
        source = ast.get_source_segment(TEXT, save)
        gather = source.index("gather_full_optimizer_state_dict")
        # save_checkpoint also performs an initial authorization check before
        # collecting state. Assert the second check, after the gather, is the
        # one that gates publication.
        revalidate = source.index("authorization_revalidator()", gather)
        status_collective = source.index("authorization_statuses = all_gather_objects", revalidate)
        publish = source.index("_save_training_checkpoint(")
        self.assertLess(gather, revalidate)
        self.assertLess(revalidate, status_collective)
        self.assertLess(status_collective, publish)
        self.assertIn("checkpoint_authorization_revalidation_failed", source)
        self.assertIn("authorization_failures", source)

    def test_validated_rank_bundle_is_forwarded_to_checkpoint_writer(self):
        save = find_function("save_checkpoint", find_function("_train_native_impl"))
        writer_calls = [
            node for node in ast.walk(save)
            if isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "_save_training_checkpoint"
        ]
        self.assertEqual(len(writer_calls), 1)
        keywords = {item.arg for item in writer_calls[0].keywords}
        self.assertIn("rank_snapshot_bundle", keywords)

    def test_rank_bundle_digest_is_bound_to_payload_and_manifest(self):
        writer = find_function("_save_training_checkpoint_unlocked")
        names = set(call_names(writer))
        self.assertIn("sha256_text", names)
        self.assertIn("stable_json", names)
        self.assertIn('"rank_snapshot_bundle_sha256"', TEXT)
        self.assertIn('"rank_snapshot_bundle": rank_snapshot_bundle', TEXT)

    def test_checkpoint_rank_bundle_step_is_bound_to_checkpoint_step(self):
        reader = find_function("_read_verified_payload_unlocked")
        source = ast.get_source_segment(TEXT, reader)
        self.assertIn('rank_bundle.get("step") != step', source)
        self.assertIn("checkpoint_rank_snapshot_step_mismatch", source)

    def test_rank_snapshot_preflight_runs_before_checkpoint_loader(self):
        train = find_function("_train_native_impl")
        source = ast.get_source_segment(TEXT, train)
        preflight = source.index("_validate_resume_rank_snapshot_preflight(")
        loader = source.index("load_training_checkpoint(")
        self.assertLess(preflight, loader)
        helper = find_function("_validate_resume_rank_snapshot_preflight")
        helper_source = ast.get_source_segment(TEXT, helper)
        self.assertIn("prepare_rank_local_restore(", helper_source)
        self.assertIn("expected_stream_cursor", helper_source)
        self.assertIn("return None", helper_source)  # legacy checkpoints remain supported

    def test_rank_snapshot_preflight_is_validation_only(self):
        helper = find_function("_validate_resume_rank_snapshot_preflight")
        names = set(call_names(helper))
        self.assertIn("prepare_rank_local_restore", names)
        self.assertNotIn("restore_rank_local_rng", names)
        source = ast.get_source_segment(TEXT, helper)
        self.assertIn("preflight only", source)

    def test_rank_local_rng_restore_runs_after_successful_checkpoint_load(self):
        train = find_function("_train_native_impl")
        source = ast.get_source_segment(TEXT, train)
        loader = source.index("load_training_checkpoint(")
        restore = source.index("restore_rank_local_rng(")
        self.assertLess(loader, restore)
        self.assertIn("rank_restore_snapshot = _validate_resume_rank_snapshot_preflight(", source)
        self.assertIn("restore_rank_local_rng(rank_restore_snapshot, data_generator=data_generator)", source)

    def test_streaming_resume_replays_exact_committed_window_cursor(self):
        train = find_function("_train_native_impl")
        source = ast.get_source_segment(TEXT, train)
        self.assertIn("skip_windows=initial_windows_consumed", source)
        self.assertIn("initial_windows_consumed = resume_dataset_state.get(\"windows_consumed\")", source)
        self.assertIn("committed_windows_consumed = windows_consumed", source)
        self.assertIn("\"windows_consumed\": int(committed_windows_consumed)", source)

    def test_stream_cursor_is_bound_to_rank_snapshot_before_checkpoint_load(self):
        train = find_function("_train_native_impl")
        source = ast.get_source_segment(TEXT, train)
        preflight = source.index("_validate_resume_rank_snapshot_preflight(")
        loader = source.index("load_training_checkpoint(")
        self.assertLess(preflight, loader)
        self.assertIn('"stream_plan_hash": dataset_state.get("stream_plan_sha256")', TEXT)
        self.assertIn('"windows_consumed": dataset_state.get("windows_consumed")', TEXT)
    def test_stream_plan_and_cursor_validation_precede_checkpoint_mutation(self):
        train = find_function("_train_native_impl")
        source = ast.get_source_segment(TEXT, train)
        plan = source.index("plan_balanced_streams(")
        stored_plan_check = source.index("resume_stream_plan_mismatch")
        preflight = source.index("_validate_resume_rank_snapshot_preflight(")
        loader = source.index("load_training_checkpoint(")
        self.assertLess(plan, stored_plan_check)
        self.assertLess(stored_plan_check, preflight)
        self.assertLess(preflight, loader)
        self.assertIn("resume_stream_balanced_windows_mismatch", source)
        self.assertIn("resume_windows_exceed_balanced_stream", source)


    def test_interrupt_and_oom_never_checkpoint_a_partial_optimizer_step(self):
        train = find_function("_train_native_impl")
        source = ast.get_source_segment(TEXT, train)
        begin = source.index("step_update_in_progress = True")
        optimizer_step = source.index("optimizer.step()")
        scheduler_step = source.index("scheduler.step()")
        commit = source.index("step_update_in_progress = False", scheduler_step)
        interrupt = source.index("except KeyboardInterrupt:")
        self.assertLess(begin, optimizer_step)
        self.assertLess(optimizer_step, scheduler_step)
        self.assertLess(scheduler_step, commit)
        self.assertLess(commit, interrupt)
        interrupt_source = source[interrupt:]
        self.assertIn("not step_update_in_progress", interrupt_source)
        oom_start = source.index("except torch.cuda.OutOfMemoryError as oom:")
        oom_end = source.index("scheduler.step()", oom_start)
        self.assertNotIn("save_checkpoint(", source[oom_start:oom_end])

    def test_distributed_resume_remains_blocked(self):
        guard = find_function("_validate_resume_topology")
        source = ast.get_source_segment(TEXT, guard)
        self.assertIn("distributed_resume_not_verified", source)
        self.assertIn("NotImplementedError", source)


    def test_checkpoint_restore_uses_distributed_model_and_optimizer_helpers(self):
        source = ast.get_source_segment(TEXT, find_function("load_training_checkpoint"))
        self.assertIn('load_full_state_dict(model, payload["model_state"])', source)
        self.assertIn(
            'load_full_optimizer_state_dict(model, optimizer, payload["optimizer_state"])',
            source,
        )
        self.assertNotIn('unwrap_model(model).load_state_dict(payload["model_state"])', source)
        self.assertNotIn('optimizer.load_state_dict(payload["optimizer_state"])', source)

    def test_distributed_resume_guard_remains_fail_closed_after_restore_wiring(self):
        guard = ast.get_source_segment(TEXT, find_function("_validate_resume_topology"))
        self.assertIn("distributed_resume_not_verified", guard)
        self.assertIn("NotImplementedError", guard)


    def test_fsdp_full_state_gather_is_cpu_offloaded_and_rank_zero_only(self):
        distributed_path = ROOT / "training" / "native" / "atomic_native" / "distributed_train.py"
        distributed_text = distributed_path.read_text(encoding="utf-8")
        distributed_tree = ast.parse(distributed_text)
        gather_model = find_function("gather_full_state_dict", distributed_tree)
        gather_optimizer = find_function("gather_full_optimizer_state_dict", distributed_tree)
        model_source = ast.get_source_segment(distributed_text, gather_model)
        optimizer_source = ast.get_source_segment(distributed_text, gather_optimizer)
        self.assertIn("FullStateDictConfig(offload_to_cpu=True, rank0_only=True)", model_source)
        self.assertIn("FullStateDictConfig(offload_to_cpu=True, rank0_only=True)", optimizer_source)
        self.assertIn("FullOptimStateDictConfig(offload_to_cpu=True, rank0_only=True)", optimizer_source)
        self.assertIn("FSDP.optim_state_dict(model, optimizer)", optimizer_source)

    def test_fsdp_restore_uses_all_rank_full_state_and_optimizer_conversion(self):
        distributed_path = ROOT / "training" / "native" / "atomic_native" / "distributed_train.py"
        distributed_text = distributed_path.read_text(encoding="utf-8")
        distributed_tree = ast.parse(distributed_text)
        restore_model = find_function("load_full_state_dict", distributed_tree)
        restore_optimizer = find_function("load_full_optimizer_state_dict", distributed_tree)
        model_source = ast.get_source_segment(distributed_text, restore_model)
        optimizer_source = ast.get_source_segment(distributed_text, restore_optimizer)
        self.assertIn("FullStateDictConfig(offload_to_cpu=True, rank0_only=False)", model_source)
        self.assertIn("model.load_state_dict(state_dict)", model_source)
        self.assertIn("FSDP.optim_state_dict_to_load", optimizer_source)
        self.assertIn("optimizer.load_state_dict(loaded)", optimizer_source)
        self.assertIn("rank0_only=False", optimizer_source)

    def test_fsdp_model_wrapper_is_not_unwrapped(self):
        distributed_path = ROOT / "training" / "native" / "atomic_native" / "distributed_train.py"
        distributed_text = distributed_path.read_text(encoding="utf-8")
        distributed_tree = ast.parse(distributed_text)
        unwrap = find_function("unwrap_model", distributed_tree)
        source = ast.get_source_segment(distributed_text, unwrap)
        self.assertIn("if _is_fsdp(model)", source)
        self.assertIn("return model", source)


if __name__ == "__main__":
    unittest.main()
