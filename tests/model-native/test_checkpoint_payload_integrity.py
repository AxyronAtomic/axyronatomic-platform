import hashlib
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch
from atomic_native.torch_train import CHECKPOINT_FORMAT, _read_verified_payload


class CheckpointPayloadIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.temp_dir.name, "checkpoint.pt")
        self.manifest_path = self.path + ".manifest.json"

    def tearDown(self):
        self.temp_dir.cleanup()

    def _write_checkpoint(self, payload):
        with open(self.path, "wb") as handle:
            torch.save(payload, handle)
        digest = hashlib.sha256()
        with open(self.path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump({"checkpoint_sha256": digest.hexdigest()}, handle)

    def test_rejects_non_object_manifest_with_value_error(self):
        self._write_checkpoint({"format": CHECKPOINT_FORMAT})
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump([], handle)
        with self.assertRaisesRegex(ValueError, "checkpoint_manifest_must_be_object"):
            _read_verified_payload(self.path)

    def test_rejects_invalid_manifest_json_with_value_error(self):
        self._write_checkpoint({"format": CHECKPOINT_FORMAT})
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            handle.write("{invalid")
        with self.assertRaisesRegex(ValueError, "checkpoint_manifest_invalid_json"):
            _read_verified_payload(self.path)

    def test_rejects_non_object_checkpoint_payload_with_value_error(self):
        self._write_checkpoint(["not", "an", "object"])
        with self.assertRaisesRegex(ValueError, "checkpoint_payload_must_be_object"):
            _read_verified_payload(self.path)

    def test_rejects_rank_bundle_manifest_binding_when_payload_bundle_is_absent(self):
        self._write_checkpoint({
            "format": CHECKPOINT_FORMAT,
            "rank_snapshot_bundle": None,
            "rank_snapshot_bundle_sha256": None,
        })
        with open(self.manifest_path, "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        manifest["rank_snapshot_bundle_sha256"] = "0" * 64
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle)
        with self.assertRaisesRegex(ValueError, "checkpoint_rank_snapshot_bundle_incomplete"):
            _read_verified_payload(self.path)

    def test_rejects_rank_bundle_payload_digest_mismatch(self):
        self._write_checkpoint({
            "format": CHECKPOINT_FORMAT,
            "rank_snapshot_bundle": {"format": "atomic-rank-snapshot-v1"},
            "rank_snapshot_bundle_sha256": "0" * 64,
        })
        with open(self.manifest_path, "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        manifest["rank_snapshot_bundle_sha256"] = "0" * 64
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle)
        with self.assertRaisesRegex(ValueError, "checkpoint_rank_snapshot_bundle_digest_mismatch"):
            _read_verified_payload(self.path)

    def test_rejects_digest_mismatch_before_deserialization(self):
        self._write_checkpoint({"format": CHECKPOINT_FORMAT})
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump({"checkpoint_sha256": "0" * 64}, handle)
        with mock.patch("atomic_native.torch_train.torch.load") as load:
            with self.assertRaisesRegex(ValueError, "checkpoint_digest_mismatch"):
                _read_verified_payload(self.path)
            load.assert_not_called()


if __name__ == "__main__":
    unittest.main()
