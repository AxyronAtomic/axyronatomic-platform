import os, tempfile, unittest, sys
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),"..",".."))
sys.path.insert(0, os.path.join(ROOT,"training","native"))
from atomic_native.config import AtomicModelConfig
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.train import train_tiny
from atomic_native.checkpoint import resume_from, verify_checkpoint_manifest
class T(unittest.TestCase):
    def test_resume_and_manifest_verify(self):
        texts=["AXYRON ATOMIC 2 desde cero","datos autorizados"]
        tok=ByteBPETokenizer.train(texts,vocab_size=265)
        cfg=AtomicModelConfig(seed=1,vocab_size=128,context_length=16,n_layers=1,d_model=8,n_heads=2,d_ff=16)
        with tempfile.TemporaryDirectory() as td:
            train_tiny(cfg,tok,texts,steps=2,checkpoint_dir=td)
            ck=os.path.join(td,"checkpoint-last.json")
            self.assertTrue(verify_checkpoint_manifest(ck))
            r=resume_from(ck)
            self.assertEqual(r["step"],2)
            self.assertIsNotNone(r["model"])
if __name__=="__main__": unittest.main()
