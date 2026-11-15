"""S2 experimental DCP scaffolding tests (no multi-GPU)."""
import os
import tempfile
import unittest

import torch


class DcpExperimentalS2Tests(unittest.TestCase):
    def test_import_and_guard(self):
        from atomic_native import dcp_experimental
        self.assertTrue(hasattr(dcp_experimental, "write_dcp_staging_experimental"))
        self.assertEqual(
            dcp_experimental.CHECKPOINT_DCP_EXPERIMENTAL_FORMAT,
            "axyron-dcp-experimental-staging-v1",
        )

    def test_requires_initialized_distributed(self):
        from atomic_native import dcp_experimental
        with tempfile.TemporaryDirectory() as td:
            model = torch.nn.Linear(4, 4)
            with self.assertRaises(RuntimeError) as ctx:
                dcp_experimental.write_dcp_staging_experimental(root_dir=td, model=model)
            self.assertIn("torch_distributed_must_be_initialized", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
