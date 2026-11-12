from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from training.native.atomic_native.readiness import build_readiness_report, validate_checkpoint_dir


class FakeCuda:
    def __init__(self, available: bool, devices: int = 0, bf16: bool = False):
        self._available = available
        self._devices = devices
        self._bf16 = bf16

    def is_available(self) -> bool:
        return self._available

    def device_count(self) -> int:
        return self._devices

    def is_bf16_supported(self) -> bool:
        return self._bf16


class FakeDist:
    @staticmethod
    def is_nccl_available() -> bool:
        return True


class FakeTorch:
    __version__ = "2.6.0"

    class version:
        cuda = "12.4"

    cuda = FakeCuda(True, devices=2, bf16=True)
    distributed = FakeDist()


class ReadinessTests(unittest.TestCase):
    def _write_checkpoint(self, root: Path) -> Path:
        ckpt = root / "checkpoint-000001"
        ckpt.mkdir()
        for name in ("config.json", "model_state.pt", "optimizer_state.pt", "scheduler_state.pt", "rng_state.json", "metadata.json"):
            (ckpt / name).write_text("{}" if name.endswith(".json") else "binary", encoding="utf-8")
        (ckpt / "metadata.json").write_text(json.dumps({"global_step": 1, "saved_at": "2026-01-01T00:00:00Z", "status": "saved"}), encoding="utf-8")
        return ckpt

    def _release_artifacts(self, root: Path) -> dict[str, Path]:
        files = {}
        for name in ("model_card", "training_manifest", "architecture_manifest", "architecture_diagram", "repo_links", "independent_evaluation_evidence", "weight_hashes", "license"):
            p = root / f"{name}.json"
            p.write_text(json.dumps({"name": name}), encoding="utf-8")
            files[name] = p
        return files

    def test_checkpoint_validation_fails_closed_when_files_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp) / "checkpoint-000001"
            ckpt.mkdir()
            (ckpt / "metadata.json").write_text(json.dumps({"global_step": 1}), encoding="utf-8")
            checks = {c.name: c for c in validate_checkpoint_dir(ckpt)}
            self.assertFalse(checks["checkpoint_files"].ok)
            self.assertFalse(checks["checkpoint_metadata"].ok)
            self.assertFalse(checks["safe_resume"].ok)

    def test_report_blocks_publication_and_training_without_required_evidence(self) -> None:
        report = build_readiness_report(torch_module=FakeTorch(), import_probe=lambda name: (False, None, "missing"))
        self.assertFalse(report["ready_for_gpu_training"])
        self.assertFalse(report["real_training_executed"])
        self.assertFalse(report["production_ready"])
        self.assertIn("checkpoint_directory", report["required_failures"])
        self.assertIn("gpu_memory_fit", report["required_failures"])
        self.assertIn("metrics_validation", report["required_failures"])
        self.assertIn("release_artifacts", report["required_failures"])

    def test_gpu_memory_fit_rejects_non_finite_non_positive_and_boolean_inputs(self) -> None:
        invalid_pairs = (
            (float("nan"), 1.0),
            (float("inf"), 1.0),
            (8.0, float("inf")),
            (0.0, 1.0),
            (-1.0, 1.0),
            (8.0, 0.0),
            (True, 1.0),
            (8.0, False),
        )
        for measured, required in invalid_pairs:
            with self.subTest(measured=measured, required=required):
                report = build_readiness_report(
                    gpu_memory_gb=measured,
                    required_memory_gb=required,
                    torch_module=FakeTorch(),
                    import_probe=lambda name: (False, None, "not needed"),
                )
                memory_check = next(c for c in report["checks"] if c["name"] == "gpu_memory_fit")
                self.assertFalse(memory_check["ok"])
                self.assertIn("gpu_memory_fit", report["required_failures"])

    def test_fresh_gpu_training_does_not_require_checkpoint_or_release_artifacts(self) -> None:
        report = build_readiness_report(
            gpu_memory_gb=80.0,
            required_memory_gb=40.0,
            torch_module=FakeTorch(),
            import_probe=lambda name: (True, "1.0.0", None),
        )
        self.assertTrue(report["ready_for_gpu_training"])
        self.assertFalse(report["ready_for_resume"])
        self.assertFalse(report["ready_for_publication"])
        self.assertEqual(report["training_failures"], [])
        self.assertIn("checkpoint_directory", report["resume_failures"])
        self.assertIn("release_artifacts", report["publication_failures"])
        self.assertFalse(report["real_training_executed"])
        self.assertFalse(report["production_ready"])

    def test_report_can_be_ready_for_gpu_training_but_still_not_production_ready(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ckpt = self._write_checkpoint(root)
            artifacts = self._release_artifacts(root)
            report = build_readiness_report(
                checkpoint_dir=ckpt,
                release_artifacts=artifacts,
                gpu_memory_gb=80.0,
                required_memory_gb=40.0,
                metrics={"loss": 1.23, "accuracy": 0.5},
                torch_module=FakeTorch(),
                import_probe=lambda name: (True, "1.0.0", None),
            )
            self.assertTrue(report["ready_for_gpu_training"])
            self.assertFalse(report["production_ready"])
            self.assertEqual(report["required_failures"], [])
            self.assertTrue(report["release_enforcement"]["independent_evaluation_evidence"])
            self.assertFalse(report["real_training_executed"])


if __name__ == "__main__":
    unittest.main()
