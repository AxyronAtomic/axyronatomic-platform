import os, sys, unittest
from unittest import mock
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..'))
sys.path.insert(0,os.path.join(ROOT,'training','native'))
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.corpus import CorpusDocument, build_manifest, verify_manifest
from atomic_native.resource_estimate import estimate_decoder_resources

import torch
from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder

class NativeTokenizerTests(unittest.TestCase):
 def test_10b_fp32_adamw_memory_floor_is_not_t4_sized(self):
  estimate=estimate_decoder_resources(vocab_size=50000,context_length=4096,layers=40,width=5120,ff_width=13824,batch_size=1)
  self.assertGreater(estimate.parameters, 8_000_000_000)
  self.assertGreater(estimate.fp32_adamw_training_floor_gib, 100.0)
  self.assertGreater(estimate.total_estimate_gib, estimate.fp32_adamw_training_floor_gib)
  expected_checkpoint_gib=estimate.parameters*12/(1024**3)
  self.assertAlmostEqual(estimate.training_checkpoint_gib,expected_checkpoint_gib,places=6)
 def test_manifest_rejects_forged_counts_and_empty_required_splits(self):
  docs=[CorpusDocument(str(i),f"documento autorizado {i}","owner-source","CC-BY-4.0","owner-record", "record:fixture-permission") for i in range(10)]
  manifest=build_manifest(docs,seed=4)
  forged=dict(manifest); forged["counts"]=dict(manifest["counts"]); forged["counts"]["train"] += 1
  from atomic_native.config import sha256_text, stable_json
  forged["manifest_sha256"]=sha256_text(stable_json({key:value for key,value in forged.items() if key!="manifest_sha256"}))
  with self.assertRaisesRegex(ValueError,"corpus_split_count_mismatch:train"):
   verify_manifest(forged)
  forged=dict(manifest); forged["counts"]=dict(manifest["counts"]); forged["counts"]["cleaned"] += 1; forged["counts"]["input"] += 1
  forged["manifest_sha256"]=sha256_text(stable_json({key:value for key,value in forged.items() if key!="manifest_sha256"}))
  with self.assertRaisesRegex(ValueError,"corpus_cleaned_count_mismatch"):
   verify_manifest(forged)
  forged=dict(manifest); forged["counts"]=dict(manifest["counts"]); forged["counts"]["test"]=True
  forged["manifest_sha256"]=sha256_text(stable_json({key:value for key,value in forged.items() if key!="manifest_sha256"}))
  with self.assertRaisesRegex(ValueError,"invalid_corpus_count:test"):
   verify_manifest(forged)
 def test_manifest_requires_authorization_and_detects_tampering(self):
  docs=[CorpusDocument(str(i),f"documento autorizado {i}","owner-source","CC-BY-4.0","owner-record", "record:fixture-permission") for i in range(10)]
  manifest=build_manifest(docs,seed=4)
  self.assertEqual(verify_manifest(manifest),manifest["manifest_sha256"])
  altered=dict(manifest); altered["train"]=list(manifest["train"]); altered["train"][0]=dict(altered["train"][0]); altered["train"][0]["text"] += " altered"
  with self.assertRaises(ValueError): verify_manifest(altered)
  with self.assertRaises(ValueError): build_manifest([CorpusDocument("x","valid text","source","MIT","provenance")])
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
 def test_bpe_never_merges_across_document_boundaries(self):
  tokenizer=ByteBPETokenizer.train(["a","b","a","b"],vocab_size=257)
  self.assertEqual(tokenizer.merges,[])
 def test_bpe_still_learns_repeated_pairs_inside_documents(self):
  tokenizer=ByteBPETokenizer.train(["ab","ab"],vocab_size=257)
  self.assertEqual(tokenizer.merges,[(b"a",b"b")])
 def test_bpe_document_boundaries_survive_ingest_chunk_flushes(self):
  with mock.patch.object(ByteBPETokenizer,"_INGEST_CHUNK_BYTES",2):
   tokenizer=ByteBPETokenizer.train(["ab","cd","ab","cd"],vocab_size=258)
  self.assertNotIn((b"b",b"c"),tokenizer.merges)

class NativeCheckpointPersistenceTests(unittest.TestCase):
 def test_checkpoint_rejects_invalid_step_and_artifact_hashes(self):
  import tempfile
  from atomic_native.torch_train import save_training_checkpoint, read_training_checkpoint
  cfg=AtomicModelConfig(vocab_size=260,context_length=16,n_layers=1,d_model=16,n_heads=2,d_ff=32)
  model=AtomicTorchDecoder(cfg); optimizer=torch.optim.AdamW(model.parameters())
  with tempfile.TemporaryDirectory() as td:
   bad_step=os.path.join(td,"bad-step.pt")
   save_training_checkpoint(bad_step,model,optimizer,step=-1,config=cfg,tokenizer_hash="a"*64,corpus_hash="b"*64,metrics={})
   with self.assertRaisesRegex(ValueError,"invalid_checkpoint_step"):
    read_training_checkpoint(bad_step)
   bad_hash=os.path.join(td,"bad-hash.pt")
   save_training_checkpoint(bad_hash,model,optimizer,step=0,config=cfg,tokenizer_hash="not-a-sha",corpus_hash="b"*64,metrics={})
   with self.assertRaisesRegex(ValueError,"invalid_checkpoint_tokenizer_hash"):
    read_training_checkpoint(bad_hash)
 def test_atomic_replace_preserves_previous_file_when_writer_fails(self):
  import tempfile
  from atomic_native.torch_train import _atomic_replace
  with tempfile.TemporaryDirectory() as td:
   path=os.path.join(td,"checkpoint.bin")
   with open(path,"wb") as handle: handle.write(b"previous-valid-checkpoint")
   def fail_writer(handle):
    handle.write(b"partial-new-checkpoint")
    raise RuntimeError("simulated_write_failure")
   with self.assertRaisesRegex(RuntimeError,"simulated_write_failure"):
    _atomic_replace(path,fail_writer)
   with open(path,"rb") as handle: self.assertEqual(handle.read(),b"previous-valid-checkpoint")
   self.assertEqual(os.listdir(td),["checkpoint.bin"])

class NativeTorchModelTests(unittest.TestCase):
 def test_native_config_uses_explicit_random_initialization_contract(self):
  cfg=AtomicModelConfig(vocab_size=260,context_length=16,n_layers=2,d_model=32,n_heads=4,d_ff=64)
  self.assertEqual(cfg.init,"random")
  cfg.validate()
  with self.assertRaisesRegex(ValueError,"init_must_be_random_for_native_model"):
   AtomicModelConfig(init="random_normal").validate()

 def test_random_init_causal_decoder_and_loss(self):
  cfg=AtomicModelConfig(vocab_size=260,context_length=16,n_layers=2,d_model=32,n_heads=4,d_ff=64,seed=7)
  model=AtomicTorchDecoder(cfg); ids=torch.randint(0,260,(2,8)); logits,loss=model(ids,ids)
  self.assertEqual(tuple(logits.shape),(2,8,260)); self.assertTrue(torch.isfinite(loss).item()); self.assertTrue(model.native_random_init)
  model.eval(); changed=ids.clone(); changed[:, -1]=(changed[:, -1]+1)%260
  changed_logits,_=model(changed)
  self.assertTrue(torch.allclose(logits[:, :-1],changed_logits[:, :-1],atol=1e-6))
 def test_native_training_runs_and_writes_verified_checkpoint(self):
  import tempfile
  from atomic_native.torch_train import train_native, load_training_checkpoint, checkpoint_artifact_paths
  from atomic_native.config import sha256_text
  texts=["AXYRON ATOMIC cybersecurity software engineering reasoning " * 8 for _ in range(4)]
  validation=["validation document for native model " * 8 for _ in range(3)]
  tokenizer=ByteBPETokenizer.train(texts,vocab_size=280)
  cfg=AtomicModelConfig(vocab_size=len(tokenizer),context_length=8,n_layers=1,d_model=16,n_heads=2,d_ff=32,seed=11)
  with tempfile.TemporaryDirectory() as td:
   result=train_native(cfg,tokenizer,texts,validation,output_dir=td,steps=2,batch_size=2,learning_rate=1e-3,eval_interval=1,eval_batches=1,checkpoint_interval=1,device="cpu",corpus_manifest_hash="test-manifest")
   checkpoint=os.path.join(td,"checkpoint-last.pt")
   self.assertEqual(result["step"],2); self.assertTrue(os.path.exists(checkpoint)); self.assertTrue(os.path.exists(checkpoint_artifact_paths(checkpoint)[1]))
   self.assertFalse(any(name.startswith(".atomic-tmp-") for name in os.listdir(td)))
   # Strict resume must not silently discard optimizer or scheduler state.
   incomplete_model=AtomicTorchDecoder(cfg)
   with self.assertRaisesRegex(ValueError,"resume_requires_optimizer"):
    load_training_checkpoint(checkpoint,incomplete_model,None,tokenizer_hash=tokenizer.hash(),corpus_hash=sha256_text("test-manifest\n"+"\n".join(texts)+"\n--VALIDATION--\n"+"\n".join(validation)),config=cfg,device="cpu",training_config=result["training_config"],strict_resume=True)
   incomplete_optimizer=torch.optim.AdamW(incomplete_model.parameters())
   with self.assertRaisesRegex(ValueError,"resume_requires_scheduler"):
    load_training_checkpoint(checkpoint,incomplete_model,incomplete_optimizer,tokenizer_hash=tokenizer.hash(),corpus_hash=sha256_text("test-manifest\n"+"\n".join(texts)+"\n--VALIDATION--\n"+"\n".join(validation)),config=cfg,device="cpu",training_config=result["training_config"],strict_resume=True)
   changed=AtomicModelConfig(vocab_size=len(tokenizer),context_length=16,n_layers=1,d_model=16,n_heads=2,d_ff=32,seed=11)
   changed_model=AtomicTorchDecoder(changed); optimizer=torch.optim.AdamW(changed_model.parameters())
   corpus_hash=sha256_text("test-manifest\n"+"\n".join(texts)+"\n--VALIDATION--\n"+"\n".join(validation))
   with self.assertRaisesRegex(ValueError,"resume_model_config_mismatch"):
    load_training_checkpoint(checkpoint,changed_model,optimizer,tokenizer_hash=tokenizer.hash(),corpus_hash=corpus_hash,config=changed,device="cpu", training_config=result["training_config"], strict_resume=True)
 def test_training_rejects_validation_split_too_short_for_context(self):
  import tempfile
  from atomic_native.torch_train import train_native
  texts=["native atomic training sample " * 8 for _ in range(4)]
  tokenizer=ByteBPETokenizer.train(texts,vocab_size=280)
  cfg=AtomicModelConfig(vocab_size=len(tokenizer),context_length=8,n_layers=1,d_model=16,n_heads=2,d_ff=32,seed=11)
  with tempfile.TemporaryDirectory() as td:
   with self.assertRaisesRegex(ValueError,"validation_tokens_must_exceed_context_length"):
    train_native(cfg,tokenizer,texts,["tiny"],output_dir=td,steps=1,batch_size=1,device="cpu")

class DistributedResumeSafetyTests(unittest.TestCase):
 def test_distributed_resume_is_blocked_until_rank_local_state_is_supported(self):
  from types import SimpleNamespace
  from atomic_native.torch_train import _validate_resume_topology
  with self.assertRaisesRegex(NotImplementedError,"distributed_resume_not_verified"):
   _validate_resume_topology("checkpoint.pt",SimpleNamespace(is_distributed=True))
 def test_single_process_resume_topology_remains_allowed(self):
  from types import SimpleNamespace
  from atomic_native.torch_train import _validate_resume_topology
  _validate_resume_topology("checkpoint.pt",SimpleNamespace(is_distributed=False))
  _validate_resume_topology(None,SimpleNamespace(is_distributed=True))

if __name__ == '__main__':
    unittest.main()
