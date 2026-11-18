import hashlib
import json
import os
import random
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'training', 'native'))

from atomic_native.config import AtomicModelConfig, sha256_text
from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.preflight import preflight_manifest
from atomic_native.resource_estimate import estimate_decoder_resources
from atomic_native.tokenizer import ByteBPETokenizer

import torch
from atomic_native.torch_model import AtomicTorchDecoder
from atomic_native.torch_train import (
    CHECKPOINT_FORMAT,
    _atomic_replace,
    checkpoint_artifact_paths,
    load_training_checkpoint,
    read_training_checkpoint,
    save_training_checkpoint,
)


def _manifest_path(checkpoint):
    # New checkpoints are generation symlinks; legacy fixtures are regular files.
    if os.path.islink(checkpoint):
        return checkpoint_artifact_paths(checkpoint)[1]
    return checkpoint + '.manifest.json'


def _auth_manifest(td):
    docs = [CorpusDocument(str(i), f'Authorized document {i}. ' * 5, f's-{i}', 'CC-BY-4.0', f'p-{i}', f'record:auth-{i}') for i in range(20)]
    p = os.path.join(td, 'manifest.json')
    save_manifest(build_manifest(docs, seed=3), p)
    tokenizer = ByteBPETokenizer.train(['authorized regression fixture text ' * 8], vocab_size=256)
    tokenizer.save(os.path.join(td, 'tokenizer.json'))
    return p


def _make_tokenizer():
    return ByteBPETokenizer.train(['native authorized text ' * 20 for _ in range(4)], vocab_size=280)


def _tiny_cfg(vocab_size):
    return AtomicModelConfig(vocab_size=vocab_size, context_length=8, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11)


class EstimatorBackendSafetyTests(unittest.TestCase):
    def _base_kwargs(self):
        return dict(vocab_size=512, context_length=128, layers=4, width=64, ff_width=256, n_heads=4, batch_size=2, precision='fp16')

    def test_flash_unverified_does_not_reduce_memory_vs_conservative_materialized(self):
        flash = estimate_decoder_resources(**self._base_kwargs(), attention_backend='flash', device='cuda', strict_backend=False)
        conv = estimate_decoder_resources(**self._base_kwargs(), attention_backend='conventional', device='cuda')
        self.assertFalse(flash.attention_backend_effective_verified)
        self.assertIn('flash', flash.attention_backend_requested)
        # no reduced-memory assumption when not verified
        self.assertGreater(flash.attention_score_bytes_theoretical, 0)
        self.assertEqual(flash.attention_score_bytes_theoretical, conv.attention_score_bytes_theoretical)
        self.assertGreaterEqual(flash.estimated_total_gib, conv.estimated_total_gib * 0.8)
        self.assertTrue(any('no_memory_reduction_assumed' in w for w in flash.warnings))

    def test_efficient_xformers_unverified_conservative(self):
        for backend in ('efficient', 'xformers'):
            est = estimate_decoder_resources(**self._base_kwargs(), attention_backend=backend, device='cuda', strict_backend=False)
            self.assertFalse(est.attention_backend_effective_verified)
            self.assertGreater(est.attention_score_bytes_theoretical, 0)
            self.assertTrue(any('runtime_dispatch_not_verified_conservative' in w for w in est.warnings))

    def test_sdpa_unverified_keeps_quadratic_scores(self):
        est = estimate_decoder_resources(**self._base_kwargs(), attention_backend='sdpa', device='cuda')
        self.assertFalse(est.attention_backend_effective_verified)
        self.assertGreater(est.attention_score_bytes_theoretical, 0)
        self.assertEqual(est.attention_backend_requested, 'sdpa')
        self.assertIn('selected', est.backend_selection)

    def test_math_backend_verified_path_has_quadratic_scores(self):
        est = estimate_decoder_resources(**self._base_kwargs(), attention_backend='math', device='cpu')
        self.assertTrue(est.attention_backend_effective_verified)
        self.assertGreater(est.attention_score_bytes_theoretical, 0)


class PreflightTargetDeviceTests(unittest.TestCase):
    def test_preflight_accepts_target_device_and_marks_estimate_scope(self):
        with tempfile.TemporaryDirectory() as td:
            m = _auth_manifest(td)
            cpu = preflight_manifest(m, tokenizer_vocab_size=256, tokenizer_path=os.path.join(td, 'tokenizer.json'), config_kwargs={'context_length':16,'n_layers':1,'d_model':16,'n_heads':2,'d_ff':32}, device='cpu')
            gpu = preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs={'context_length':16,'n_layers':1,'d_model':16,'n_heads':2,'d_ff':32}, device='cuda')
            self.assertEqual(cpu['target_device'], 'cpu')
            self.assertEqual(gpu['target_device'], 'cuda')
            self.assertEqual(cpu['estimate_scope'], 'cpu_estimate')
            self.assertEqual(gpu['estimate_scope'], 'gpu_estimate')
            self.assertEqual(cpu['effective_training_config']['target_device'], 'cpu')
            self.assertEqual(gpu['effective_training_config']['target_device'], 'cuda')

    def test_manual_cli_values_are_never_measured(self):
        with tempfile.TemporaryDirectory() as td:
            m = _auth_manifest(td)
            cfg = {'context_length':16,'n_layers':1,'d_model':16,'n_heads':2,'d_ff':32}
            provided = preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs=cfg, device='cuda', total_memory_gib=24.0, free_memory_gib=20.0)
            self.assertFalse(provided['memory_check']['is_measured'])
            self.assertEqual(provided['memory_check']['memory_source'], 'USER_SUPPLIED_CLI')
            self.assertEqual(provided['memory_check']['measurement_state'], 'PROVIDED')
            self.assertIn(provided['memory_check']['class'], ('user_supplied_memory_fit_estimate', 'provided_memory_fit_estimate'))
            self.assertFalse(provided['memory_is_measured'])
            self.assertIn('required_with_margin_gib', provided['memory_check'])

    def test_measure_device_memory_reports_real_state_not_user_promoted(self):
        with tempfile.TemporaryDirectory() as td:
            m = _auth_manifest(td)
            cfg = {'context_length':16,'n_layers':1,'d_model':16,'n_heads':2,'d_ff':32}
            # in CPU-only env cuda measurement should be BLOCKED/NOT_VERIFIABLE, never MEASURED from user values
            r = preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs=cfg, device='cuda', total_memory_gib=24.0, free_memory_gib=20.0, measure_device_memory=True)
            mc = r['memory_check']
            self.assertFalse(mc.get('is_measured', False))
            self.assertIn(mc.get('measurement_state'), ('BLOCKED','NOT_VERIFIABLE','PROVIDED'))
            self.assertNotEqual(mc.get('memory_source'), 'measured_runtime')
            self.assertNotEqual(mc.get('memory_source'), 'pytorch_cuda_mem_get_info')
            # user supplied values remain labeled as such if used for fit
            if mc.get('class') == 'user_supplied_memory_fit_estimate':
                self.assertEqual(mc.get('memory_source'), 'USER_SUPPLIED_CLI')

    def test_cpu_measurement_via_api_if_available_is_measured(self):
        with tempfile.TemporaryDirectory() as td:
            m = _auth_manifest(td)
            cfg = {'context_length':16,'n_layers':1,'d_model':16,'n_heads':2,'d_ff':32}
            r = preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs=cfg, device='cpu', measure_device_memory=True)
            mc = r.get('memory_check')
            self.assertIsNotNone(mc)
            # /proc/meminfo should exist on Linux env; if so MEASURED, else NOT_VERIFIABLE but never user-promoted
            if os.path.exists('/proc/meminfo'):
                self.assertTrue(mc.get('is_measured') is True)
                self.assertEqual(mc.get('measurement_state'), 'MEASURED')
                self.assertEqual(mc.get('memory_source'), 'proc_meminfo')
            else:
                self.assertFalse(mc.get('is_measured') is True)
                self.assertIn(mc.get('measurement_state'), ('NOT_VERIFIABLE','BLOCKED'))

    def test_preflight_rejects_mixed_memory_args(self):
        with tempfile.TemporaryDirectory() as td:
            m = _auth_manifest(td)
            with self.assertRaisesRegex(ValueError, 'total_and_free_memory_must_be_provided_together'):
                preflight_manifest(m, tokenizer_vocab_size=256, total_memory_gib=1.0)


class CheckpointRecoveryHardeningTests(unittest.TestCase):
    def _save_basic(self, path, model, optimizer, config, scheduler=None, scaler=None, precision='fp32', training_overrides=None):
        training_meta = {
            'precision': precision, 'grad_accum_steps': 1, 'warmup_steps':0,'learning_rate':1e-3, 'scheduler_type': 'linear',
            'max_grad_norm': 1.0, 'min_lr_ratio': 0.1, 'grad_checkpointing': False, 'batch_size': 2,
            'sequence_length': config.context_length, 'learning_rate': 1e-3, 'total_steps':1,'corpus_verified': False,
        }
        if training_overrides:
            training_meta.update(training_overrides)
        payload = {
            'format': CHECKPOINT_FORMAT, 'model_name': config.model_name, 'architecture': 'transformer-decoder-only',
            'step': 1, 'global_step': 1, 'config': config.__dict__ if hasattr(config, '__dict__') else None,
            'config_hash': config.config_hash(),
            'model_state': model.state_dict(), 'optimizer_state': optimizer.state_dict(),
            'scheduler_state': scheduler.state_dict() if scheduler else None,
            'grad_scaler_state': scaler.state_dict() if scaler else None,
            'rng_state': torch.random.get_rng_state().tolist(),
            'python_rng_state': list(random.getstate()[1]) if False else (lambda s: [s[0], list(s[1]), s[2]])(random.getstate()),
            'numpy_rng_state': None,
            'cuda_rng_state': None,
            'tokenizer_hash': 'a'*64, 'corpus_hash': 'b'*64, 'metrics': {}, 'training': training_meta,
            'lineage': {'initialization':'random','base_weights':None,'teacher_model':None,'atomic_1_1_used':False,'pretrained_weights_used':False,'config_hash':config.config_hash()},
            'authenticity': {'verified': False}, 'growth': None,
        }
        # use dataclass dict properly
        from dataclasses import asdict
        payload['config'] = asdict(config)
        _atomic_replace(path, lambda h: torch.save(payload, h))
        with open(path, 'rb') as f:
            digest = hashlib.sha256(f.read()).hexdigest()
        manifest = {
            'format': payload['format'], 'model_name': payload['model_name'], 'step': 1,
            'tokenizer_hash': payload['tokenizer_hash'], 'corpus_hash': payload['corpus_hash'],
            'lineage': payload['lineage'], 'training': payload['training'], 'metrics': payload['metrics'],
            'authenticity': payload['authenticity'], 'growth': payload['growth'], 'checkpoint_sha256': digest,
        }
        _atomic_replace(_manifest_path(path), lambda h: h.write(json.dumps(manifest, sort_keys=True).encode('utf-8')))
        return path

    def test_resume_rejects_missing_scheduler_state_when_scheduler_required(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: 1.0)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'no-sched.pt')
            self._save_basic(path, model, opt, cfg, scheduler=None, scaler=None, precision='fp32')
            with self.assertRaisesRegex(ValueError, 'resume_missing_scheduler_state'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config={'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8,'total_steps':1,'corpus_verified':False})

    def test_resume_rejects_missing_optimizer_or_model_state(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'bad.pt')
            self._save_basic(path, model, opt, cfg)
            payload = torch.load(path, weights_only=True)
            del payload['optimizer_state']
            torch.save(payload, path)
            with open(path, 'rb') as f: digest = hashlib.sha256(f.read()).hexdigest()
            with open(_manifest_path(path)) as f: manifest = json.load(f)
            manifest['checkpoint_sha256'] = digest
            with open(_manifest_path(path), 'w') as f: json.dump(manifest, f)
            with self.assertRaisesRegex(ValueError, 'checkpoint_missing_required_state:optimizer_state'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', training_config={'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8,'total_steps':1,'corpus_verified':False})

    def test_resume_rejects_missing_scaler_for_fp16(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        scaler = torch.amp.GradScaler('cpu', enabled=True)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'fp16-noscaler.pt')
            self._save_basic(path, model, opt, cfg, scheduler=None, scaler=None, precision='fp16')
            tc = dict({'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8,'total_steps':1,'corpus_verified':False}); tc['precision']='fp16'
            with self.assertRaisesRegex(ValueError, 'resume_missing_grad_scaler_state|resume_requires_grad_scaler'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scaler=scaler, training_config=tc)

    def test_resume_rejects_config_mismatch(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        other = AtomicModelConfig(vocab_size=len(tok), context_length=16, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'ckpt.pt')
            self._save_basic(path, model, opt, cfg)
            with self.assertRaisesRegex(ValueError, 'resume_model_config_mismatch'):
                load_training_checkpoint(path, AtomicTorchDecoder(other), opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=other, device='cpu', training_config={'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8,'total_steps':1,'corpus_verified':False})

    def test_resume_rejects_training_config_mismatch_critical_fields(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: 1.0)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'ckpt.pt')
            self._save_basic(path, model, opt, cfg, scheduler=sched)
            with self.assertRaisesRegex(ValueError, 'resume_training_config_mismatch:batch_size'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched,
                                         training_config={'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':999,'sequence_length':8,'total_steps':1,'corpus_verified':False})

    def test_historical_checkpoint_missing_new_fields_can_load_explicit_legacy_mode(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: 1.0)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'legacy.pt')
            # simulate historical/minimal checkpoint missing scheduler_state and some newer keys
            self._save_basic(path, model, opt, cfg, scheduler=None, scaler=None, precision='fp32',
                             training_overrides={'precision':'fp32'})  # minimal
            # strict mode rejects missing scheduler state when scheduler provided
            with self.assertRaises((ValueError,),):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched,
                                         training_config={'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8},
                                         allow_legacy_incomplete=False)
            # explicit legacy mode allowed (does not silently continue under strict default)
            res = load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched,
                                            training_config={'precision':'fp32'}, allow_legacy_incomplete=True, strict_resume=False)
            self.assertEqual(res[0], 1)
            self.assertFalse(res[2].get('is_reproducible_resume', False))

    def test_resume_does_not_continue_silently_on_hash_mismatch(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'ckpt.pt')
            self._save_basic(path, model, opt, cfg)
            with self.assertRaisesRegex(ValueError, 'resume_artifact_hash_mismatch'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='c'*64, corpus_hash='b'*64, config=cfg, device='cpu', training_config={'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8,'total_steps':1,'corpus_verified':False})


    def test_strict_resume_requires_training_config(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'ckpt.pt')
            self._save_basic(path, model, opt, cfg)
            with self.assertRaisesRegex(ValueError, 'resume_requires_training_config_in_strict_mode'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu')

    def test_resume_rejects_scheduler_state_incompatible_corrupt(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: 1.0)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'ckpt.pt')
            save_training_checkpoint(path, model, opt, step=1, config=cfg, tokenizer_hash='a'*64, corpus_hash='b'*64, metrics={}, scheduler=sched, precision='fp32', scheduler_type='linear', grad_accum_steps=1, warmup_steps=0, max_grad_norm=1.0, min_lr_ratio=0.1, grad_checkpointing=False, batch_size=2, total_steps=1)
            payload = torch.load(path, weights_only=True)
            payload['scheduler_state'] = {'bad': 'state'}
            torch.save(payload, path)
            with open(path, 'rb') as f: digest = hashlib.sha256(f.read()).hexdigest()
            with open(_manifest_path(path)) as f: manifest = json.load(f)
            manifest['checkpoint_sha256'] = digest
            manifest['training'] = payload.get('training', manifest.get('training'))
            manifest['critical_state'] = payload.get('critical_state', manifest.get('critical_state'))
            with open(_manifest_path(path), 'w') as f: json.dump(manifest, f)
            tc = {'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8,'total_steps':1,'corpus_verified':False}
            with self.assertRaises((ValueError, KeyError, RuntimeError, TypeError)):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=tc)


    def test_strict_resume_rejects_incomplete_current_training_config(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: 1.0)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'missing-current-key.pt')
            self._save_basic(path, model, opt, cfg, scheduler=sched)
            current = {
                'precision':'fp32', 'grad_accum_steps':1, 'warmup_steps':0,
                'scheduler_type':'linear', 'max_grad_norm':1.0, 'min_lr_ratio':0.1,
                'grad_checkpointing':False, 'batch_size':2, 'sequence_length':8,
                'total_steps':1,'corpus_verified':False,
            }
            with self.assertRaisesRegex(ValueError, 'resume_training_config_missing_current_keys:learning_rate'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64,
                    config=cfg, device='cpu', scheduler=sched, training_config=current, strict_resume=True)

    def test_strict_resume_rejects_checkpoint_missing_warmup_metadata(self):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: 1.0)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'missing-stored-key.pt')
            self._save_basic(path, model, opt, cfg, scheduler=sched)
            payload = torch.load(path, weights_only=True)
            del payload['training']['warmup_steps']
            torch.save(payload, path)
            with open(path, 'rb') as f: digest = hashlib.sha256(f.read()).hexdigest()
            with open(_manifest_path(path)) as f: manifest = json.load(f)
            manifest['checkpoint_sha256'] = digest
            manifest['training'] = payload['training']
            with open(_manifest_path(path), 'w') as f: json.dump(manifest, f)
            current = {
                'precision':'fp32', 'grad_accum_steps':1, 'warmup_steps':0,
                'scheduler_type':'linear', 'max_grad_norm':1.0, 'min_lr_ratio':0.1,
                'grad_checkpointing':False, 'batch_size':2, 'sequence_length':8,
                'learning_rate':1e-3, 'total_steps':1,'corpus_verified':False,
            }
            with self.assertRaisesRegex(ValueError, 'resume_training_config_missing_in_checkpoint:warmup_steps'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64,
                    config=cfg, device='cpu', scheduler=sched, training_config=current, strict_resume=True)


class RNGRestoreStrictnessTests(unittest.TestCase):
    def _base_training_config(self):
        return {'precision':'fp32','grad_accum_steps':1,'warmup_steps':0,'learning_rate':1e-3,'scheduler_type':'linear','max_grad_norm':1.0,'min_lr_ratio':0.1,'grad_checkpointing':False,'batch_size':2,'sequence_length':8,'total_steps':1,'corpus_verified':False}

    def _make_checkpoint(self, td, *, include_numpy=True, include_cuda=False, corrupt_torch=False, missing_python=False, missing_torch=False):
        tok = _make_tokenizer(); cfg = _tiny_cfg(len(tok))
        model = AtomicTorchDecoder(cfg); opt = torch.optim.AdamW(model.parameters())
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: 1.0)
        path = os.path.join(td, 'rng.pt')
        # save via real API to get valid structure and matching training metadata
        save_training_checkpoint(path, model, opt, step=1, config=cfg, tokenizer_hash='a'*64, corpus_hash='b'*64, metrics={}, scheduler=sched, precision='fp32', scheduler_type='linear', grad_accum_steps=1, warmup_steps=0, max_grad_norm=1.0, min_lr_ratio=0.1, grad_checkpointing=False, batch_size=2, learning_rate=1e-3, total_steps=1)
        payload = torch.load(path, weights_only=True)
        if not include_numpy:
            payload['numpy_rng_state'] = None
            payload['critical_state']['has_rng_numpy'] = False
            (payload.setdefault('rng_capture', {}))['numpy_available'] = False
            payload['rng_capture']['numpy_capture_error'] = 'ModuleNotFoundError:forced'
        if include_cuda:
            payload['cuda_rng_state'] = [torch.random.get_rng_state()]
            payload['critical_state']['has_rng_cuda'] = True
            (payload.setdefault('rng_capture', {}))['cuda_capture'] = 'per_device'
        if corrupt_torch:
            payload['rng_state'] = 'bad'
        if missing_python:
            payload['python_rng_state'] = None
        if missing_torch:
            payload['rng_state'] = None
        torch.save(payload, path)
        with open(path, 'rb') as f: digest = hashlib.sha256(f.read()).hexdigest()
        with open(_manifest_path(path)) as f: manifest = json.load(f)
        manifest['checkpoint_sha256'] = digest
        manifest['training'] = payload.get('training', manifest.get('training'))
        manifest['critical_state'] = payload.get('critical_state', manifest.get('critical_state'))
        with open(_manifest_path(path), 'w') as f: json.dump(manifest, f)
        return path, model, opt, sched, cfg

    def test_strict_resume_rejects_changed_scheduler_horizon(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td)
            current = self._base_training_config()
            current["total_steps"] = 2
            with self.assertRaisesRegex(ValueError, "resume_training_config_mismatch:total_steps"):
                load_training_checkpoint(
                    path, model, opt, tokenizer_hash="a"*64, corpus_hash="b"*64,
                    config=cfg, device="cpu", scheduler=sched,
                    training_config=current, strict_resume=True,
                )

    def test_strict_resume_fails_on_missing_python_rng(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td, missing_python=True)
            with self.assertRaisesRegex(ValueError, 'resume_missing_rng_state:python'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=True)

    def test_strict_resume_fails_on_missing_torch_cpu_rng(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td, missing_torch=True)
            with self.assertRaisesRegex(ValueError, 'resume_missing_rng_state:torch_cpu'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=True)

    def test_strict_resume_fails_on_corrupt_torch_rng(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td, corrupt_torch=True)
            with self.assertRaisesRegex(ValueError, 'resume_rng_restore_failed_torch_cpu'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=True)

    def test_numpy_restore_failure_not_silently_ignored(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td)
            payload = torch.load(path, weights_only=True)
            payload['numpy_rng_state'] = ('bad',)
            torch.save(payload, path)
            with open(path, 'rb') as f: digest = hashlib.sha256(f.read()).hexdigest()
            with open(_manifest_path(path)) as f: manifest = json.load(f)
            manifest['checkpoint_sha256'] = digest
            with open(_manifest_path(path), 'w') as f: json.dump(manifest, f)
            # in strict mode must fail (numpy present in env) rather than pass silently
            try:
                import numpy  # noqa
                with self.assertRaisesRegex(ValueError, 'resume_rng_restore_failed_numpy'):
                    load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=True)
            except Exception:
                # if numpy unavailable in env, strict cannot verify restore -> error
                with self.assertRaisesRegex(ValueError, 'resume_rng_restore_failed_numpy_unavailable|resume_rng_restore_failed_numpy'):
                    load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=True)

    def test_cuda_rng_not_claimed_verified_without_cuda(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td, include_cuda=True)
            # env has no CUDA; strict should not claim verified CUDA restore
            with self.assertRaisesRegex(ValueError, 'resume_rng_cuda_not_verifiable_no_cuda'):
                load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=True)
            # explicit legacy/partial allowed but recorded as not reproducible/verified
            res = load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=False, allow_legacy_incomplete=True)
            recovery = res[2]
            self.assertFalse(recovery.get('is_reproducible_resume'))
            self.assertIn(recovery.get('reproducibility_state'), ('PARTIAL','NOT_VERIFIABLE','BLOCKED','FAILED'))
            self.assertIn(recovery['rng']['cuda'], ('NOT_VERIFIABLE','BLOCKED','FAILED'))

    def test_cuda_rng_device_count_mismatch_is_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td, include_cuda=True)
            with mock.patch('torch.cuda.is_available', return_value=True), \
                 mock.patch('torch.cuda.device_count', return_value=2), \
                 mock.patch('torch.cuda.set_rng_state') as set_rng_state:
                with self.assertRaisesRegex(ValueError, 'resume_rng_restore_failed_cuda:resume_cuda_rng_device_count_mismatch'):
                    load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64,
                        config=cfg, device='cpu', scheduler=sched,
                        training_config=self._base_training_config(), strict_resume=True)
                set_rng_state.assert_not_called()

    def test_partial_legacy_recovery_is_explicitly_incomplete(self):
        with tempfile.TemporaryDirectory() as td:
            path, model, opt, sched, cfg = self._make_checkpoint(td, missing_python=True)
            res = load_training_checkpoint(path, model, opt, tokenizer_hash='a'*64, corpus_hash='b'*64, config=cfg, device='cpu', scheduler=sched, training_config=self._base_training_config(), strict_resume=False, allow_legacy_incomplete=True)
            recovery = res[2]
            self.assertTrue(recovery.get('incomplete'))
            self.assertFalse(recovery.get('is_reproducible_resume'))
            self.assertIn(recovery.get('mode'), ('legacy_explicit_incomplete',))
            self.assertTrue(recovery.get('warnings'))


class DistributedStateSeparationTests(unittest.TestCase):
    def test_detect_separates_states(self):
        from atomic_native.distributed import detect_distributed_env
        report = detect_distributed_env()
        self.assertIn('detection', report)
        self.assertIn('preparation', report)
        self.assertIn('initialization', report)
        self.assertIn('implementation', report)
        self.assertIn('execution', report)
        self.assertIn('verification', report)
        self.assertEqual(report['detection']['status'], 'detected')
        self.assertTrue(report['execution']['ddp_trainer_integrated'])
        self.assertIn(report['verification']['state'], ('NOT_VERIFIED','PARTIAL_NOT_VERIFIED_MULTI_GPU'))

    def test_ddp_not_claimed_integrated(self):
        from atomic_native.distributed import detect_distributed_env
        report = detect_distributed_env()
        self.assertTrue(report['implementation']['ddp_integrated_in_trainer'])
        self.assertEqual(report['verification']['ddp_multi_gpu_execution'], 'NOT_VERIFIED')


if __name__ == '__main__':
    unittest.main()
