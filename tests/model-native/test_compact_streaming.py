import hashlib
import json
import os
import sys
import tempfile
import tracemalloc
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.compact_manifest import (
    COMPACT_MANIFEST_FORMAT,
    _assign_split,
    ingest_jsonl_compact,
    iter_compact_split,
    load_compact_manifest,
    save_compact_manifest,
    verify_compact_manifest,
)
from atomic_native.data_pipeline import resolve_stream_source
from atomic_native.launch import build_profile, run_preflight
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import train_from_manifest


def _row(index):
    return {
        "id": f"compact-{index}",
        "text": f"Compact manifest document {index} has distinct words for streaming verification. " * 2,
        "source": "fixture-source",
        "license": "CC-BY-4.0",
        "provenance": "fixture://compact",
        "authorization": "record:fixture-permission",
    }


def _write_jsonl(path, count):
    with open(path, "w", encoding="utf-8") as handle:
        for index in range(count):
            handle.write(json.dumps(_row(index), ensure_ascii=False) + "\n")


class CompactManifestTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.input_path = os.path.join(self.td.name, "docs.jsonl")
        _write_jsonl(self.input_path, 80)
        self.out_dir = os.path.join(self.td.name, "corpus")
        self.ingested = ingest_jsonl_compact(self.input_path, self.out_dir, seed=5)
        self.manifest_path = self.ingested["manifest_path"]

    def tearDown(self):
        self.td.cleanup()

    def test_manifest_has_no_corpus_text_and_verifies_progressively(self):
        with open(self.manifest_path, "r", encoding="utf-8") as handle:
            raw = handle.read()
        manifest = load_compact_manifest(self.manifest_path)
        self.assertEqual(manifest["format"], COMPACT_MANIFEST_FORMAT)
        self.assertNotIn("Compact manifest document", raw)
        self.assertNotIn('"text"', raw)
        self.assertLess(os.path.getsize(self.manifest_path), 4096)
        report = verify_compact_manifest(self.manifest_path)
        self.assertTrue(report["ok"])
        self.assertEqual(report["verification"]["mode"], "progressive-jsonl")
        self.assertEqual(report["counts"]["train"] + report["counts"]["validation"] + report["counts"]["test"],
                         report["counts"]["cleaned"])
        records = list(iter_compact_split(self.manifest_path, "train"))
        self.assertEqual(len(records), manifest["counts"]["train"])
        self.assertIn("sha256", records[0])

    def test_split_seed_changes_assignments_and_is_reproducible(self):
        same_seed_dir = os.path.join(self.td.name, "same-seed")
        other_seed_dir = os.path.join(self.td.name, "other-seed")
        same = ingest_jsonl_compact(self.input_path, same_seed_dir, seed=5)
        other = ingest_jsonl_compact(self.input_path, other_seed_dir, seed=6)

        def assignments(manifest_path, manifest):
            result = {}
            for split, entry in manifest["splits"].items():
                split_path = os.path.join(os.path.dirname(manifest_path), entry["path"])
                with open(split_path, "r", encoding="utf-8") as handle:
                    for line in handle:
                        result[json.loads(line)["id"]] = split
            return result

        same_assignments = assignments(same["manifest_path"], same["manifest"])
        original_assignments = assignments(self.manifest_path, self.ingested["manifest"])
        self.assertEqual(same_assignments, original_assignments)
        other_assignments = assignments(other["manifest_path"], other["manifest"])
        self.assertNotEqual(same_assignments, other_assignments)

    def test_input_digest_matches_exact_source_bytes(self):
        with open(self.input_path, "rb") as handle:
            expected = hashlib.sha256(handle.read()).hexdigest()
        self.assertEqual(self.ingested["manifest"]["dataset"]["input_sha256"], expected)

    def test_compact_split_digest_is_verified_before_first_record_is_yielded(self):
        train_path = os.path.join(self.out_dir, self.ingested["manifest"]["splits"]["train"]["path"])
        with open(train_path, "ab") as handle:
            handle.write(b"tampered-after-first-record")
        iterator = iter_compact_split(self.manifest_path, "train")
        with self.assertRaisesRegex(ValueError, "compact_split_digest_mismatch:train"):
            next(iterator)


    def test_ingest_rejects_boolean_seed(self):
        with self.assertRaisesRegex(ValueError, "compact_seed_must_be_integer"):
            ingest_jsonl_compact(self.input_path, os.path.join(self.td.name, "bad-seed"), seed=True)

    def test_pipeline_config_rejects_invalid_numeric_types_and_non_finite_values(self):
        from atomic_native.data_pipeline import DataPipelineConfig

        invalid_configs = (
            {"min_chars": True},
            {"near_dup_shingle_size": 2.5},
            {"max_near_dup_candidates": False},
            {"near_dup_jaccard_threshold": float("nan")},
            {"max_non_printable_ratio": float("inf")},
        )
        for values in invalid_configs:
            with self.subTest(values=values):
                with self.assertRaises(ValueError):
                    DataPipelineConfig(**values).validate()

    def test_stream_source_batch_resume_and_packed_cache_integrity(self):
        import torch
        from types import SimpleNamespace
        from atomic_native.data_pipeline import (
            PackedCorpus, StreamBatchIterator, StreamSourceSpec,
            load_packed_corpus, save_packed_corpus,
        )

        invalid_source = StreamSourceSpec(
            split="train", sequence_length=True, tokenizer_hash="tokenizer",
            manifest_hash="manifest", documents=(),
        )
        with self.assertRaisesRegex(ValueError, "sequence_length_must_be_at_least_two"):
            invalid_source.validate()

        class OneWindowStream:
            spec = SimpleNamespace(sequence_length=2)

            def iter_from(self, skip_windows, max_windows=None):
                return iter(((torch.tensor([1, 2]), torch.tensor([2, 3])),))

        iterator = StreamBatchIterator(
            OneWindowStream(), batch_size=2, context_length=2, device="cpu",
        )
        with self.assertRaisesRegex(ValueError, "streaming_dataset_exhausted"):
            iterator.next_batch()
        self.assertEqual(iterator.windows_consumed, 1)

        packed = PackedCorpus(
            input_ids=torch.tensor([1, 2, 3], dtype=torch.long),
            sequence_length=2, tokenizer_hash="tokenizer-hash",
            document_count=1, source_manifest_hash="source-manifest-hash",
        )
        cache_path = os.path.join(self.td.name, "packed-cache.pt")
        digest = save_packed_corpus(packed, cache_path)
        restored = load_packed_corpus(cache_path, expected_sha256=digest)
        self.assertEqual(restored.input_ids.tolist(), [1, 2, 3])
        self.assertEqual(restored.document_count, 1)



    def test_verifier_rejects_record_in_wrong_seeded_split(self):
        manifest = load_compact_manifest(self.manifest_path)
        entry = manifest["splits"]["train"]
        train_path = os.path.join(self.out_dir, entry["path"])
        with open(train_path, "r", encoding="utf-8") as handle:
            rows = [json.loads(line) for line in handle]
        replacement_id = next(
            f"tampered-{index}" for index in range(10000)
            if _assign_split(f"tampered-{index}", tuple(manifest["split_ratios"]), manifest["seed"]) != "train"
        )
        rows[0]["id"] = replacement_id
        payload = "".join(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n" for row in rows).encode("utf-8")
        with open(train_path, "wb") as handle:
            handle.write(payload)
        entry["sha256"] = hashlib.sha256(payload).hexdigest()
        entry["bytes"] = len(payload)
        save_compact_manifest(manifest, self.manifest_path)
        with self.assertRaisesRegex(ValueError, "compact_record_assigned_to_wrong_split:train"):
            verify_compact_manifest(self.manifest_path)

    def test_manifest_rejects_invalid_input_digest_and_split_ratios(self):
        manifest = load_compact_manifest(self.manifest_path)
        manifest["dataset"]["input_sha256"] = "z" * 64
        with self.assertRaisesRegex(ValueError, "compact_input_sha256_invalid"):
            save_compact_manifest(manifest, self.manifest_path)
        manifest = load_compact_manifest(self.manifest_path)
        manifest["split_ratios"] = [0.8, 0.2, 0.2]
        with self.assertRaisesRegex(ValueError, "compact_split_ratios_invalid"):
            save_compact_manifest(manifest, self.manifest_path)

    def test_manifest_rejects_non_hex_digest_even_when_manifest_is_resigned(self):
        from atomic_native.config import sha256_text, stable_json

        manifest = load_compact_manifest(self.manifest_path)
        manifest["splits"]["train"]["sha256"] = "g" * 64
        body = {key: value for key, value in manifest.items() if key != "manifest_sha256"}
        manifest["manifest_sha256"] = sha256_text(stable_json(body))
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle, ensure_ascii=False, indent=2, sort_keys=True)
        with self.assertRaisesRegex(ValueError, "compact_split_sha256_invalid:train"):
            load_compact_manifest(self.manifest_path)

    def test_digest_detects_untracked_jsonl_modification(self):
        train_path = os.path.join(self.out_dir, "train.jsonl")
        with open(train_path, "ab") as handle:
            handle.write(b"\n")
        with self.assertRaisesRegex(ValueError, "compact_split_record_count_mismatch|compact_split_digest_mismatch|blank_jsonl_line"):
            verify_compact_manifest(self.manifest_path)

    def test_duplicate_records_across_splits_are_rejected(self):
        train_path = os.path.join(self.out_dir, "train.jsonl")
        validation_path = os.path.join(self.out_dir, "validation.jsonl")
        with open(train_path, "r", encoding="utf-8") as handle:
            first = handle.readline()
        with open(validation_path, "ab") as handle:
            handle.write(first.encode("utf-8"))
        with self.assertRaisesRegex(ValueError, "duplicate_corpus_document_id"):
            verify_compact_manifest(self.manifest_path)

    def test_record_hash_detects_tampered_text(self):
        train_path = os.path.join(self.out_dir, "train.jsonl")
        with open(train_path, "r", encoding="utf-8") as handle:
            rows = [json.loads(line) for line in handle]
        rows[0]["text"] = rows[0]["text"] + " tampered"
        with open(train_path, "w", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps(row, sort_keys=True) + "\n")
        with self.assertRaisesRegex(ValueError, "corpus_record_hash_mismatch|compact_split_digest_mismatch"):
            verify_compact_manifest(self.manifest_path)

    def test_verification_memory_does_not_scale_with_corpus(self):
        peaks = {}
        for count in (200, 5000):
            directory = os.path.join(self.td.name, f"memory-{count}")
            os.makedirs(directory)
            source = os.path.join(directory, "docs.jsonl")
            _write_jsonl(source, count)
            out = os.path.join(directory, "corpus")
            ingest_jsonl_compact(source, out, seed=5)
            tracemalloc.start()
            verify_compact_manifest(os.path.join(out, "manifest.json"))
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            peaks[count] = peak
        self.assertLess(peaks[5000], peaks[200] * 1.5 + 1_000_000)
        self.assertLess(peaks[5000], 2_000_000)

    def test_streaming_resume_cursor_replays_exact_window_suffix(self):
        import torch
        from atomic_native.data_pipeline import StreamingTokenWindows, StreamBatchIterator

        manifest = load_compact_manifest(self.manifest_path)
        train_rows = list(iter_compact_split(self.manifest_path, "train"))
        tokenizer = ByteBPETokenizer.train([row["text"] for row in train_rows], vocab_size=300)
        spec = resolve_stream_source(
            self.manifest_path, manifest, "train", tokenizer, sequence_length=8,
        )
        stream = StreamingTokenWindows(spec, tokenizer)
        uninterrupted = list(stream.iter_from(0))
        self.assertGreater(len(uninterrupted), 4)

        committed_cursor = 3
        resumed = StreamBatchIterator(
            stream, batch_size=2, context_length=8, device="cpu",
            skip_windows=committed_cursor,
            max_windows=len(uninterrupted) - committed_cursor,
        )
        replayed = []
        while resumed.windows_consumed < len(uninterrupted):
            inputs, targets = resumed.next_batch(allow_partial=True)
            replayed.extend(zip(inputs.cpu(), targets.cpu()))

        expected_suffix = uninterrupted[committed_cursor:]
        self.assertEqual(len(replayed), len(expected_suffix))
        for (actual_x, actual_y), (expected_x, expected_y) in zip(replayed, expected_suffix):
            self.assertTrue(torch.equal(actual_x, expected_x))
            self.assertTrue(torch.equal(actual_y, expected_y))
        self.assertEqual(resumed.windows_consumed, len(uninterrupted))

    def test_compact_training_never_materializes_legacy_manifest_or_texts(self):
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in iter_compact_split(self.manifest_path, "train")],
            vocab_size=300,
        )
        tokenizer_path = os.path.join(self.td.name, "tokenizer.json")
        tokenizer.save(tokenizer_path)
        config = AtomicModelConfig(vocab_size=len(tokenizer), context_length=8, n_layers=1,
                                   d_model=16, n_heads=2, d_ff=32, seed=7)
        with mock.patch("atomic_native.torch_train.load_manifest", side_effect=AssertionError("legacy-manifest-loaded")), \
             mock.patch("atomic_native.torch_train.encode_texts", side_effect=AssertionError("full-corpus-encoded")):
            result = train_from_manifest(
                self.manifest_path, output_dir=os.path.join(self.td.name, "train"),
                config=config, tokenizer_path=tokenizer_path, streaming=True,
                steps=2, batch_size=2, eval_interval=1, eval_batches=1,
                checkpoint_interval=1, device="cpu",
            )
        self.assertTrue(result["streaming"])
        self.assertTrue(result["end_to_end_streaming"])
        self.assertEqual(result["manifest_format"], COMPACT_MANIFEST_FORMAT)
        self.assertEqual(result["stream_partition"]["rank"], 0)
        self.assertEqual(result["stream_partition"]["world_size"], 1)
        self.assertEqual(result["compact_verification"]["verification"]["peak_retained_documents"], 1)

    def test_preflight_verifies_compact_manifest_progressively(self):
        profile = build_profile("smoke_test")
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in iter_compact_split(self.manifest_path, "train")],
            vocab_size=profile.config.vocab_size,
        )
        tokenizer_path = os.path.join(self.td.name, "preflight-tokenizer.json")
        tokenizer.save(tokenizer_path)
        report = run_preflight(
            profile, manifest_path=self.manifest_path, tokenizer_path=tokenizer_path,
            cuda_available=False, gpu_count=0,
        )
        check = next(item for item in report["checks"] if item["id"] == "dataset_manifest")
        self.assertEqual(check["status"], "PASS")
        self.assertIn("compact manifest verified progressively", check["detail"])
        evaluation = next(item for item in report["checks"] if item["id"] == "evaluation")
        self.assertEqual(evaluation["status"], "PASS")

    def test_compact_requires_streaming_and_supports_train_only_tokenizer_training(self):
        with self.assertRaisesRegex(ValueError, "compact_manifest_requires_streaming"):
            train_from_manifest(self.manifest_path, output_dir=os.path.join(self.td.name, "x"),
                                streaming=False, steps=1, device="cpu")
        config = AtomicModelConfig(vocab_size=280, context_length=8, n_layers=1,
                                   d_model=16, n_heads=2, d_ff=32, seed=7)
        tokenizer_out = os.path.join(self.td.name, "trained-from-compact.json")
        with mock.patch("atomic_native.torch_train.encode_texts", side_effect=AssertionError("full-corpus-encoded")):
            result = train_from_manifest(
                self.manifest_path, output_dir=os.path.join(self.td.name, "y"),
                config=config, streaming=True, steps=1, batch_size=2, eval_interval=1,
                eval_batches=1, checkpoint_interval=1, device="cpu",
                vocab_size=config.vocab_size, tokenizer_out=tokenizer_out,
            )
        self.assertTrue(result["streaming"])
        self.assertTrue(result["end_to_end_streaming"])
        self.assertTrue(os.path.exists(tokenizer_out))
        self.assertFalse(result["test_split_used_for_training"])


    def test_group_id_keeps_related_documents_in_one_split(self):
        source = os.path.join(self.td.name, "grouped-docs.jsonl")
        with open(source, "w", encoding="utf-8") as handle:
            for index in range(120):
                row = _row(index)
                row["group_id"] = f"source-family-{index // 2}"
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        out_dir = os.path.join(self.td.name, "grouped-corpus")
        result = ingest_jsonl_compact(source, out_dir, seed=13)
        assignments = {}
        for split, entry in result["manifest"]["splits"].items():
            with open(os.path.join(out_dir, entry["path"]), "r", encoding="utf-8") as handle:
                for line in handle:
                    row = json.loads(line)
                    self.assertIn("group_id", row)
                    previous = assignments.setdefault(row["group_id"], split)
                    self.assertEqual(previous, split, row["group_id"])
        self.assertEqual(len(assignments), 60)
        self.assertEqual(
            result["manifest"]["provenance"]["split_policy"],
            "sha256-seeded-group-id-or-document-id-threshold",
        )
        self.assertTrue(verify_compact_manifest(result["manifest_path"])["ok"])

    def test_records_without_group_id_fall_back_to_document_id(self):
        manifest = load_compact_manifest(self.manifest_path)
        for split, entry in manifest["splits"].items():
            with open(os.path.join(self.out_dir, entry["path"]), "r", encoding="utf-8") as handle:
                for line in handle:
                    row = json.loads(line)
                    self.assertNotIn("group_id", row)
                    self.assertEqual(
                        _assign_split(row["id"], tuple(manifest["split_ratios"]), manifest["seed"]),
                        split,
                    )
        self.assertTrue(verify_compact_manifest(self.manifest_path)["ok"])

    def test_ingest_rejects_invalid_group_id(self):
        for invalid in ("", "   ", 123, None, ["family"]):
            with self.subTest(group_id=invalid):
                source = os.path.join(self.td.name, "invalid-group.jsonl")
                row = _row(1)
                row["group_id"] = invalid
                with open(source, "w", encoding="utf-8") as handle:
                    handle.write(json.dumps(row) + "\n")
                with self.assertRaisesRegex(ValueError, "corpus_group_id_must_be_non_empty_string"):
                    ingest_jsonl_compact(source, os.path.join(self.td.name, "invalid-group-out"))

    def test_verifier_rejects_group_assigned_to_wrong_split(self):
        manifest = load_compact_manifest(self.manifest_path)
        entry = manifest["splits"]["train"]
        train_path = os.path.join(self.out_dir, entry["path"])
        with open(train_path, "r", encoding="utf-8") as handle:
            rows = [json.loads(line) for line in handle]
        wrong_group = next(
            f"tampered-family-{index}" for index in range(10000)
            if _assign_split(
                f"tampered-family-{index}",
                tuple(manifest["split_ratios"]),
                manifest["seed"],
            ) != "train"
        )
        rows[0]["group_id"] = wrong_group
        payload = "".join(
            json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n" for row in rows
        ).encode("utf-8")
        with open(train_path, "wb") as handle:
            handle.write(payload)
        entry["sha256"] = hashlib.sha256(payload).hexdigest()
        entry["bytes"] = len(payload)
        save_compact_manifest(manifest, self.manifest_path)
        with self.assertRaisesRegex(ValueError, "compact_record_assigned_to_wrong_split:train"):
            verify_compact_manifest(self.manifest_path)


class CompactManifestPathSecurityTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.base = os.path.join(self.td.name, "corpus")
        source = os.path.join(self.td.name, "docs.jsonl")
        _write_jsonl(source, 80)
        self.ingested = ingest_jsonl_compact(source, self.base, seed=5)
        self.manifest_path = self.ingested["manifest_path"]

    def tearDown(self):
        self.td.cleanup()

    def _set_split_path(self, split, value):
        manifest = load_compact_manifest(self.manifest_path)
        manifest["splits"][split]["path"] = value
        save_compact_manifest(manifest, self.manifest_path)

    def _symlink(self, target, link):
        try:
            os.symlink(target, link)
        except (OSError, NotImplementedError) as exc:
            self.skipTest(f"symlink unsupported: {exc}")

    def test_normal_split_file_is_accepted(self):
        report = verify_compact_manifest(self.manifest_path)
        self.assertTrue(report["ok"])
        self.assertEqual(len(list(iter_compact_split(self.manifest_path, "train"))),
                         self.ingested["counts"]["train"])

    def test_internal_symlink_is_accepted(self):
        link = os.path.join(self.base, "train-link.jsonl")
        self._symlink("train.jsonl", link)
        self._set_split_path("train", "train-link.jsonl")
        report = verify_compact_manifest(self.manifest_path)
        self.assertTrue(report["ok"])
        self.assertEqual(len(list(iter_compact_split(self.manifest_path, "train"))),
                         self.ingested["counts"]["train"])

    def test_external_symlink_is_rejected_without_reading_target(self):
        outside = os.path.join(self.td.name, "outside.jsonl")
        with open(outside, "w", encoding="utf-8") as handle:
            handle.write("external file must never be read\n")
        link = os.path.join(self.base, "train-link.jsonl")
        self._symlink(outside, link)
        self._set_split_path("train", "train-link.jsonl")
        outside_real = os.path.realpath(outside)
        with mock.patch("builtins.open", wraps=open) as tracked:
            with self.assertRaisesRegex(ValueError, "compact_split_path_must_not_escape_manifest_directory"):
                verify_compact_manifest(self.manifest_path)
            with self.assertRaisesRegex(ValueError, "compact_split_path_must_not_escape_manifest_directory"):
                list(iter_compact_split(self.manifest_path, "train"))
        opened = {
            os.path.realpath(os.fspath(call.args[0]))
            for call in tracked.call_args_list if call.args
        }
        self.assertNotIn(outside_real, opened)

    def test_broken_symlink_is_rejected(self):
        link = os.path.join(self.base, "train-link.jsonl")
        self._symlink("missing-target.jsonl", link)
        self._set_split_path("train", "train-link.jsonl")
        with self.assertRaisesRegex(ValueError, "compact_split_path_unresolvable"):
            verify_compact_manifest(self.manifest_path)
        with self.assertRaisesRegex(ValueError, "compact_split_path_unresolvable"):
            list(iter_compact_split(self.manifest_path, "train"))

    def test_parent_traversal_and_absolute_paths_are_rejected(self):
        outside = os.path.join(self.td.name, "outside.jsonl")
        with open(outside, "w", encoding="utf-8") as handle:
            handle.write("external file must never be read\n")
        for value, expected in (
            ("../outside.jsonl", "compact_split_path_must_not_escape_manifest_directory"),
            (outside, "compact_split_path_must_be_relative"),
        ):
            with self.subTest(path=value):
                self._set_split_path("train", value)
                with self.assertRaisesRegex(ValueError, expected):
                    verify_compact_manifest(self.manifest_path)
                with self.assertRaisesRegex(ValueError, expected):
                    list(iter_compact_split(self.manifest_path, "train"))

    def test_resolve_stream_source_rejects_external_symlink(self):
        outside = os.path.join(self.td.name, "outside.jsonl")
        with open(outside, "w", encoding="utf-8") as handle:
            handle.write("external file must never be read\n")
        link = os.path.join(self.base, "train-link.jsonl")
        self._symlink(outside, link)
        self._set_split_path("train", "train-link.jsonl")
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in iter_compact_split(self.manifest_path, "validation")],
            vocab_size=300,
        )
        manifest = load_compact_manifest(self.manifest_path)
        with self.assertRaisesRegex(ValueError, "compact_split_path_must_not_escape_manifest_directory"):
            resolve_stream_source(self.manifest_path, manifest, "train", tokenizer, 8)

    def test_iter_rejects_file_replaced_after_prior_verification(self):
        verify_compact_manifest(self.manifest_path)
        train_path = os.path.join(self.base, "train.jsonl")
        with open(train_path, "rb") as handle:
            original = handle.read()
        with open(train_path, "wb") as handle:
            handle.write(original[:-1] + b" ")
        with self.assertRaisesRegex(ValueError, "compact_split_digest_mismatch|compact_split_record_count_mismatch|compact_split_byte_count_mismatch|invalid_jsonl|corpus_record_hash_mismatch"):
            list(iter_compact_split(self.manifest_path, "train"))

    def test_resolve_stream_source_rejects_file_replaced_after_prior_verification(self):
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in iter_compact_split(self.manifest_path, "validation")],
            vocab_size=300,
        )
        verify_compact_manifest(self.manifest_path)
        train_path = os.path.join(self.base, "train.jsonl")
        with open(train_path, "rb") as handle:
            original = handle.read()
        with open(train_path, "wb") as handle:
            handle.write(original[:-1] + b" ")
        manifest = load_compact_manifest(self.manifest_path)
        with self.assertRaisesRegex(ValueError, "split_file_digest_mismatch"):
            resolve_stream_source(self.manifest_path, manifest, "train", tokenizer, 8)

    def test_swap_to_external_symlink_before_open_is_rejected_without_external_read(self):
        outside = os.path.join(self.td.name, "outside.jsonl")
        with open(outside, "w", encoding="utf-8") as handle:
            handle.write("external file must never be read\n")
        outside_real = os.path.realpath(outside)
        real_path = os.path.join(self.base, "train.jsonl")
        import atomic_native.compact_manifest as cm
        real_open = os.open
        swaps = {"count": 0}

        def swapping_open(path, flags, *args):
            # Trigger once after verification has selected a real in-base target.
            if swaps["count"] == 0 and os.path.basename(path) == "train.jsonl":
                swaps["count"] += 1
                os.unlink(path)
                os.symlink(outside, path)
            return real_open(path, flags, *args)

        try:
            with mock.patch("builtins.open", wraps=open) as tracked, \
                 mock.patch.object(cm.os, "open", side_effect=swapping_open):
                with self.assertRaisesRegex(ValueError, "compact_split_path_must_not_escape_manifest_directory|compact_split_path_unresolvable"):
                    verify_compact_manifest(self.manifest_path)
            opened = {
                os.path.realpath(os.fspath(call.args[0]))
                for call in tracked.call_args_list if call.args
            }
            self.assertNotIn(outside_real, opened)
            self.assertEqual(swaps["count"], 1)
        finally:
            try:
                if os.path.islink(real_path):
                    os.unlink(real_path)
            except FileNotFoundError:
                pass

    def test_deleted_split_file_is_rejected(self):
        os.unlink(os.path.join(self.base, "train.jsonl"))
        with self.assertRaisesRegex(ValueError, "compact_split_path_unresolvable|compact_split_file_missing"):
            verify_compact_manifest(self.manifest_path)
        with self.assertRaisesRegex(ValueError, "compact_split_path_unresolvable|compact_split_file_missing"):
            list(iter_compact_split(self.manifest_path, "train"))


if __name__ == "__main__":
    unittest.main()
