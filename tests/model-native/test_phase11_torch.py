import os, sys, unittest
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..'))
sys.path.insert(0,os.path.join(ROOT,'training','native'))
from atomic_native.tokenizer import ByteBPETokenizer

class NativeTokenizerTests(unittest.TestCase):
 def test_byte_bpe_round_trip_utf8_and_determinism(self):
  texts=['AXYRON ATOMIC 2 desde cero','modelo nativo español','entrenamiento reproducible']
  a=ByteBPETokenizer.train(texts,vocab_size=300); b=ByteBPETokenizer.train(texts,vocab_size=300)
  sample='AXYRON ATOMIC 2: modelo nativo ñ'
  self.assertEqual(a.encode(sample),b.encode(sample)); self.assertEqual(a.decode(a.encode(sample)),sample)
  self.assertEqual(a.hash(),b.hash()); self.assertGreaterEqual(len(a),256)
 def test_tokenizer_artifact_hash_validation(self):
  import tempfile
  with tempfile.TemporaryDirectory() as td:
   path=os.path.join(td,'tokenizer.json'); tok=ByteBPETokenizer.train(['texto autorizado'],vocab_size=280)
   tok.save(path); loaded=ByteBPETokenizer.load(path)
   self.assertEqual(tok.hash(),loaded.hash()); self.assertEqual(tok.encode('prueba'),loaded.encode('prueba'))
try:
 import torch
 from atomic_native.config import AtomicModelConfig
 from atomic_native.torch_model import AtomicTorchDecoder
 class NativeTorchModelTests(unittest.TestCase):
  def test_random_init_causal_decoder_and_loss(self):
   cfg=AtomicModelConfig(vocab_size=260,context_length=16,n_layers=2,d_model=32,n_heads=4,d_ff=64,seed=7)
   model=AtomicTorchDecoder(cfg); ids=torch.randint(0,260,(2,8)); logits,loss=model(ids,ids)
   self.assertEqual(tuple(logits.shape),(2,8,260)); self.assertTrue(torch.isfinite(loss).item()); self.assertTrue(model.native_random_init)
except ImportError: pass
if __name__=='__main__': unittest.main()
