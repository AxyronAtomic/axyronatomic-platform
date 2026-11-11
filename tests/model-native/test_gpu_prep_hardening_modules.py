import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'training', 'native'))

from atomic_native.hardware import detect_hardware
from atomic_native.distributed import detect_distributed_env, distributed_sampler_indices, allreduce_sum_values, validate_process_consistency
from atomic_native.evidence import create_evidence_record, write_evidence_record, verify_checkpoint_artifact, verify_checkpoint_artifact_available
from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.preflight import preflight_manifest


class HardwareModuleTests(unittest.TestCase):
    def test_detect_hardware_cpu_safe(self):
        report = detect_hardware()
        self.assertIn('recommended_device', report)
        self.assertIn('cuda_available', report)
        self.assertIn('distributed_backends', report)
        self.assertEqual(report['status'], 'detected')

    def test_detect_hardware_handles_missing_torch(self):
        import builtins
        real_import = builtins.__import__
        def fake_import(name, *a, **k):
            if name == 'torch':
                raise ImportError('no torch')
            return real_import(name, *a, **k)
        with mock.patch('builtins.__import__', side_effect=fake_import):
            # re-importing module-level torch not trivial; call function behavior via module patch
            import importlib, atomic_native.hardware as hw
            with mock.patch.object(hw, 'torch', None):
                report = hw.detect_hardware()
        self.assertFalse(report['cuda_available'])
        self.assertEqual(report['recommended_device'], 'cpu')


class DistributedModuleTests(unittest.TestCase):
    def test_detect_distributed_env_single_process(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            env = detect_distributed_env()
        self.assertEqual(env['status'], 'single_process')
        self.assertIn('fsdp_readiness', env)

    def test_sampler_indices_and_consistency_logic(self):
        idx0 = distributed_sampler_indices(10, rank=0, world_size=2, seed=7, shuffle=True)
        idx1 = distributed_sampler_indices(10, rank=1, world_size=2, seed=7, shuffle=True)
        self.assertEqual(len(idx0), 5)
        self.assertEqual(len(idx1), 5)
        self.assertEqual(sorted(idx0 + idx1), list(range(10)))
        self.assertEqual(allreduce_sum_values([1.0, 2.0], world_size=4), [4.0, 8.0])
        self.assertTrue(validate_process_consistency({'a':1},{'a':1},['a']))
        with self.assertRaises(ValueError):
            validate_process_consistency({'a':1},{'a':2},['a'])

    def test_env_detects_distributed_vars(self):
        with mock.patch.dict(os.environ, {'WORLD_SIZE': '4', 'RANK': '1', 'LOCAL_RANK': '1'}, clear=False):
            env = detect_distributed_env()
        self.assertEqual(env['status'], 'distributed_env_detected')
        self.assertEqual(env['env']['RANK'], '1')


class EvidenceModuleTests(unittest.TestCase):
    def _manifest(self, td):
        docs=[CorpusDocument(str(i),f'Authorized doc {i}. '*4,f'src-{i}','CC-BY-4.0',f'prov-{i}',f'record:auth-{i}') for i in range(20)]
        p=os.path.join(td,'m.json'); save_manifest(build_manifest(docs,seed=1),p); return p

    def test_create_and_write_evidence_record(self):
        with tempfile.TemporaryDirectory() as td:
            rec = create_evidence_record(config={'x':1}, hardware={'cpu':True}, hashes={'h':'a'*64},
                                         lineage={'init':'random'}, metrics={'loss':1.0}, result='ok',
                                         errors=[], recovery_state={'resumed':False}, artifacts={'ckpt':None}, duration_seconds=0.1)
            path = write_evidence_record(os.path.join(td,'evidence.json'), rec)
            with open(path,encoding='utf-8') as f:
                data = json.load(f)
            self.assertEqual(data['schema'],'axyron-gpu-prep-evidence-v2')
            self.assertIn('execution_id', data)
            self.assertIn('commit', data)
            self.assertIn('timestamp_utc', data)
            self.assertIn('versions', data)
            self.assertIn('attention_backend', data)
            self.assertEqual(data['result'],'ok')

    def test_checkpoint_artifact_unavailable_not_verified(self):
        with tempfile.TemporaryDirectory() as td:
            status = verify_checkpoint_artifact(os.path.join(td,'missing.pt'))
            self.assertFalse(status['verified'])
            self.assertIn(status['verification_state'], ('NOT_VERIFIABLE','MANIFEST_ONLY'))

    def test_preflight_rejects_insufficient_memory_when_requested(self):
        with tempfile.TemporaryDirectory() as td:
            m=self._manifest(td)
            with self.assertRaises(ValueError):
                preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs={'context_length':16,'n_layers':1,'d_model':16,'n_heads':2,'d_ff':32},
                                   total_memory_gib=0.0001, free_memory_gib=0.0001, reject_if_insufficient=True)
            r = preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs={'context_length':16,'n_layers':1,'d_model':16,'n_heads':2,'d_ff':32},
                                   total_memory_gib=0.0001, free_memory_gib=0.0001, reject_if_insufficient=False)
            self.assertFalse(r['ok'])
            self.assertFalse(r['memory_check']['sufficient'])
            self.assertEqual(r.get('error'), 'estimated_insufficient_memory')

    def test_preflight_grad_checkpointing_affects_estimate(self):
        with tempfile.TemporaryDirectory() as td:
            m=self._manifest(td)
            base = preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs={'context_length':64,'n_layers':4,'d_model':64,'n_heads':4,'d_ff':256},
                                      batch_size=2, grad_checkpointing=False)
            ckpt = preflight_manifest(m, tokenizer_vocab_size=256, config_kwargs={'context_length':64,'n_layers':4,'d_model':64,'n_heads':4,'d_ff':256},
                                      batch_size=2, grad_checkpointing=True)
            self.assertTrue(base['effective_training_config']['grad_checkpointing'] is False)
            self.assertTrue(ckpt['effective_training_config']['grad_checkpointing'] is True)
            self.assertLessEqual(ckpt['resource_estimate']['activation_bytes_estimated'], base['resource_estimate']['activation_bytes_estimated'])


if __name__ == '__main__':
    unittest.main()
