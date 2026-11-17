import os
import re
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.hardware import detect_hardware


class GpuDependencyValidationTests(unittest.TestCase):
    def setUp(self):
        with open(os.path.join(ROOT, "training/native/Dockerfile"), "r", encoding="utf-8") as handle:
            self.dockerfile = handle.read()
        with open(os.path.join(ROOT, "training/native/requirements-gpu.txt"), "r", encoding="utf-8") as handle:
            self.requirements = handle.read()

    def test_docker_base_and_python_are_pinned_consistently(self):
        self.assertIn("FROM ${CUDA_BASE_IMAGE}", self.dockerfile)
        self.assertIn("ARG CUDA_BASE_IMAGE=nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04", self.dockerfile)
        self.assertIn("python3-pip", self.dockerfile)
        self.assertIn("python3-venv", self.dockerfile)
        self.assertEqual(sys.version_info[:2], (3, 12))
        self.assertIn("/workspace/persistent", self.dockerfile)

    def test_torch_pin_matches_docker_arg_and_uses_cuda_index(self):
        pin = re.search(r"^torch==([^\s]+)$", self.requirements, re.MULTILINE)
        self.assertIsNotNone(pin)
        self.assertIn("https://download.pytorch.org/whl/cu128", self.requirements)
        arg = re.search(r"ARG TORCH_VERSION=([^\s]+)", self.dockerfile)
        self.assertIsNotNone(arg)
        self.assertEqual(arg.group(1), pin.group(1))
        self.assertIn("torch.__version__.startswith('${TORCH_VERSION}')", self.dockerfile)

    def test_gpu_lock_file_matches_requirements_pin_and_cuda_index(self):
        with open(os.path.join(ROOT, "scripts/gpuai_prep/requirements-gpu.lock.txt"), "r", encoding="utf-8") as handle:
            lock = handle.read()
        requirement_pin = re.search(r"^torch==([^\s]+)$", self.requirements, re.MULTILINE)
        lock_pin = re.search(r"^torch==([^\s]+)$", lock, re.MULTILINE)
        self.assertIsNotNone(requirement_pin)
        self.assertIsNotNone(lock_pin)
        self.assertEqual(lock_pin.group(1), requirement_pin.group(1))
        self.assertIn("https://download.pytorch.org/whl/cu128", lock)

    def test_cuda_dependent_checks_are_explicitly_not_verifiable_without_gpu(self):
        report = detect_hardware()
        self.assertIn("torch_version", report)
        if report["cuda_available"]:
            self.assertIsInstance(report["bf16_supported"], bool)
            self.assertTrue(report["fp16_supported"])
            self.assertTrue(report["distributed_backends"]["nccl"])
        else:
            self.assertFalse(report["cuda_available"])
            self.assertIsNone(report["bf16_supported"])
            self.assertIsNone(report["fp16_supported"])
            self.assertEqual(report["recommended_device"], "cpu")

    def test_entrypoint_requires_cuda_when_asked_and_does_not_hide_failure(self):
        with open(os.path.join(ROOT, "training/native/docker/entrypoint.sh"), "r", encoding="utf-8") as handle:
            entrypoint = handle.read()
        self.assertIn("ATOMIC_REQUIRE_CUDA", entrypoint)
        self.assertIn("torch.cuda.is_available()", entrypoint)
        self.assertIn("sys.exit(1)", entrypoint)


if __name__ == "__main__":
    unittest.main()
