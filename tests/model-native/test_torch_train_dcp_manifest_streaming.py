import json
import os
import tempfile
import unittest

from atomic_native.config import AtomicModelConfig, sha256_text, stable_json
from atomic_native.corpus import build_manifest, normalize_text
from atomic_native.torch_train import load_training_checkpoint, train_from_manifest


def _row(id_, text):
    txt = normalize_text(text)
    return {
        "id": id_,
        "text": txt,
        "source": "unit_test",
        "license": "MIT",
        "provenance": "synthetic",
        "authorization": "test_authorized",
        "sha256": sha256_text(txt),
    }


class DcpTrainManifestStreamingTests(unittest.TestCase):
    def test_train_from_manifest_dcp_streaming_saves_and_loads_dataset_state(self):
        with tempfile.TemporaryDirectory() as td:
            # build a minimal valid manifest
            docs = []
            for i in range(6):
                docs.append(
                    type("D", (), {
                        "id": f"d{i}",
                        "text": (f"AXYRON ATOMIC streaming dataset state test sentence number {i}. " * 12),
                        "source": "unit_test",
                        "license": "MIT",
                        "provenance": "synthetic",
                        "authorization": "doi:10.1234/test-auth-xyz",
                    })()
                )
            manifest = build_manifest(docs, seed=7)
            manifest_path = os.path.join(td, "manifest.json")
            with open(manifest_path, "w", encoding="utf-8") as f:
                json.dump(manifest, f)
            outdir = os.path.join(td, "run")
            os.makedirs(outdir, exist_ok=True)
            result = train_from_manifest(
                manifest_path,
                output_dir=outdir,
                vocab_size=280,
                config_kwargs={"context_length": 8, "n_layers": 1, "d_model": 16, "n_heads": 2, "d_ff": 32, "seed": 11},
                steps=1,
                batch_size=2,
                learning_rate=1e-3,
                eval_interval=1,
                eval_batches=1,
                checkpoint_interval=1,
                device="cpu",
                streaming=True,
                checkpoint_backend="dcp",
            )
            checkpoint = os.path.join(outdir, "checkpoint-last.pt")
            ptr = checkpoint + ".dcp.json"
            self.assertTrue(os.path.exists(ptr))
            with open(ptr, "r", encoding="utf-8") as f:
                meta = json.load(f)
            payload_path = os.path.join(meta["dcp_dir"], "train_payload.json")
            self.assertTrue(os.path.isfile(payload_path))
            with open(payload_path, "r", encoding="utf-8") as f:
                payload = json.load(f)
            self.assertIsInstance(payload.get("dataset_state"), dict)
            self.assertEqual(payload["dataset_state"].get("format"), "atomic-stream-dataset-state-v1")
            self.assertIn("windows_consumed", payload["dataset_state"])
            # load to verify dataset_state is returned
            from atomic_native.torch_model import AtomicTorchDecoder
            import torch
            cfg2 = result["config"]
            from atomic_native.config import AtomicModelConfig as AMC
            cfg_loaded = AMC(**cfg2)
            model2 = AtomicTorchDecoder(cfg_loaded)
            optim2 = torch.optim.AdamW(model2.parameters())
            from atomic_native.torch_train import build_scheduler
            tc = result["training_config"]
            total_steps = tc.get("total_steps") or tc.get("scheduler_total_steps") or 1
            sched2 = build_scheduler(optim2, total_steps=total_steps, warmup_steps=int(tc.get("warmup_steps", 0)), scheduler_type=tc.get("scheduler_type", "cosine"), min_lr_ratio=float(tc.get("min_lr_ratio", 0.1)))
            step, metrics, recovery, ds = load_training_checkpoint(
                checkpoint,
                model2,
                optim2,
                tokenizer_hash=result["tokenizer_hash"],
                corpus_hash=result["corpus_hash"],
                config=cfg_loaded,
                device="cpu",
                scheduler=sched2,
                training_config=tc,
                strict_resume=False,
                allow_legacy_incomplete=True,
            )
            self.assertEqual(step, result["step"])
            self.assertIsInstance(ds, dict)
            self.assertEqual(ds.get("format"), "atomic-stream-dataset-state-v1")


if __name__ == "__main__":
    unittest.main()
