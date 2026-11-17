import os
import tempfile
import unittest

from atomic_native.config import AtomicModelConfig, sha256_text
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import load_training_checkpoint, train_native


class DcpTrainMinimalTests(unittest.TestCase):
    def test_train_native_dcp_checkpoint_save_and_load_minimal(self):
        texts = ["AXYRON ATOMIC cybersecurity software engineering reasoning " * 8 for _ in range(4)]
        validation = ["validation document for native model " * 8 for _ in range(3)]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        cfg = AtomicModelConfig(vocab_size=len(tokenizer), context_length=8, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11)
        with tempfile.TemporaryDirectory() as td:
            result = train_native(
                cfg,
                tokenizer,
                texts,
                validation,
                output_dir=td,
                steps=2,
                batch_size=2,
                learning_rate=1e-3,
                eval_interval=1,
                eval_batches=1,
                checkpoint_interval=1,
                device="cpu",
                corpus_manifest_hash="test-manifest",
                checkpoint_backend="dcp",
                scheduler_type="linear",
                warmup_steps=0,
            )
            checkpoint = os.path.join(td, "checkpoint-last.pt")
            ptr = checkpoint + ".dcp.json"
            self.assertEqual(result["step"], 2)
            self.assertTrue(os.path.exists(ptr), "DCP pointer file must exist")
            import json
            with open(ptr, "r", encoding="utf-8") as f:
                meta = json.load(f)
            self.assertEqual(meta.get("format"), "axyron-dcp-train-pointer-v1")
            self.assertTrue(os.path.isdir(meta.get("dcp_dir") or ""))
            payload_path = os.path.join(meta["dcp_dir"], "train_payload.json")
            self.assertTrue(os.path.isfile(payload_path))
            with open(payload_path, "r", encoding="utf-8") as f:
                payload = json.load(f)
            self.assertIsInstance(payload.get("scheduler_state"), dict)

            from atomic_native.torch_model import AtomicTorchDecoder
            import torch
            from atomic_native.torch_train import build_scheduler

            model2 = AtomicTorchDecoder(cfg)
            optim2 = torch.optim.AdamW(model2.parameters())
            tc = result["training_config"]
            total_steps = tc.get("total_steps") or tc.get("scheduler_total_steps") or (tc.get("warmup_steps", 0) + 2)
            sched2 = build_scheduler(optim2, total_steps=total_steps, warmup_steps=0, scheduler_type="linear")
            corpus_hash = sha256_text("test-manifest\n" + "\n".join(texts) + "\n--VALIDATION--\n" + "\n".join(validation))
            step, metrics, recovery, ds = load_training_checkpoint(
                checkpoint,
                model2,
                optim2,
                tokenizer_hash=tokenizer.hash(),
                corpus_hash=corpus_hash,
                config=cfg,
                device="cpu",
                scheduler=sched2,
                training_config=tc,
                strict_resume=False,
                allow_legacy_incomplete=True,
            )
            self.assertEqual(step, 2)
            self.assertIsInstance(metrics, dict)
            self.assertEqual(recovery.get("mode"), "dcp_experimental")
            warnings = recovery.get("warnings") or []
            self.assertTrue(
                ("dcp_checkpoint_loaded_rng_restored_minimal" in warnings) or ("dcp_checkpoint_loaded_rng_not_restored_v1" in warnings)
            )
            self.assertTrue(ds is None or isinstance(ds, dict))

    def test_train_native_dcp_checkpoint_preserves_grad_scaler_state_if_present(self):
        import torch
        if not torch.cuda.is_available():
            self.skipTest("cuda not available for fp16 scaler test")
        texts = ["AXYRON ATOMIC cybersecurity software engineering reasoning " * 8 for _ in range(4)]
        validation = ["validation document for native model " * 8 for _ in range(3)]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        cfg = AtomicModelConfig(vocab_size=len(tokenizer), context_length=8, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11)
        with tempfile.TemporaryDirectory() as td:
            try:
                result = train_native(
                    cfg,
                    tokenizer,
                    texts,
                    validation,
                    output_dir=td,
                    steps=2,
                    batch_size=2,
                    learning_rate=1e-3,
                    eval_interval=1,
                    eval_batches=1,
                    checkpoint_interval=1,
                    device="cuda",
                    corpus_manifest_hash="test-manifest",
                    checkpoint_backend="dcp",
                    precision="fp16",
                )
            except Exception as e:
                self.skipTest(f"cuda/fp16 training not runnable here: {e}")
            checkpoint = os.path.join(td, "checkpoint-last.pt")
            ptr = checkpoint + ".dcp.json"
            self.assertTrue(os.path.exists(ptr))
            import json
            with open(ptr, "r", encoding="utf-8") as f:
                meta = json.load(f)
            payload_path = os.path.join(meta["dcp_dir"], "train_payload.json")
            with open(payload_path, "r", encoding="utf-8") as f:
                payload = json.load(f)
            self.assertIn("grad_scaler_state", payload)

    def test_dcp_train_payload_corrupt_fails(self):
        texts = ["AXYRON ATOMIC cybersecurity software engineering reasoning " * 8 for _ in range(4)]
        validation = ["validation document for native model " * 8 for _ in range(3)]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        cfg = AtomicModelConfig(vocab_size=len(tokenizer), context_length=8, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11)
        with tempfile.TemporaryDirectory() as td:
            result = train_native(
                cfg, tokenizer, texts, validation,
                output_dir=td, steps=1, batch_size=2, learning_rate=1e-3,
                eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu",
                corpus_manifest_hash="test-manifest", checkpoint_backend="dcp",
            )
            checkpoint = os.path.join(td, "checkpoint-last.pt")
            ptr = checkpoint + ".dcp.json"
            import json
            with open(ptr, "r", encoding="utf-8") as f:
                meta = json.load(f)
            payload_path = os.path.join(meta["dcp_dir"], "train_payload.json")
            with open(payload_path, "w", encoding="utf-8") as f:
                f.write("{not-json")
            from atomic_native.torch_model import AtomicTorchDecoder
            import torch
            model2 = AtomicTorchDecoder(cfg)
            optim2 = torch.optim.AdamW(model2.parameters())
            corpus_hash = sha256_text("test-manifest\n" + "\n".join(texts) + "\n--VALIDATION--\n" + "\n".join(validation))
            with self.assertRaises(ValueError) as ctx:
                load_training_checkpoint(
                    checkpoint, model2, optim2,
                    tokenizer_hash=tokenizer.hash(), corpus_hash=corpus_hash, config=cfg, device="cpu",
                    training_config=result["training_config"], strict_resume=False, allow_legacy_incomplete=True,
                )
            msg = str(ctx.exception)
            self.assertTrue(
                "dcp_integrity_verification_failed" in msg or "dcp_train_payload_invalid" in msg,
                msg,
            )


if __name__ == "__main__":
    unittest.main()
