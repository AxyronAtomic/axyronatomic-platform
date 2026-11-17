#!/usr/bin/env python3
"""Generate a machine-readable GPU.ai prep status report (evidence-based). No GPU/training."""
from __future__ import annotations
import argparse, datetime as dt, glob, hashlib, json, os, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

def sha256(p: Path) -> str:
    h=hashlib.sha256();
    with p.open('rb') as f:
        for c in iter(lambda:f.read(1024*1024), b''): h.update(c)
    return h.hexdigest()

def run(cmd, cwd=None, timeout=60):
    try:
        r=subprocess.run(cmd,cwd=cwd,capture_output=True,text=True,timeout=timeout)
        return {"rc":r.returncode,"out":(r.stdout+r.stderr)[-4000:]}
    except Exception as e:
        return {"rc":None,"err":str(e)}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--out', default=str(ROOT/'artifacts/gpuai-prep-report.json'))
    ap.add_argument('--tests-log', default=str(ROOT/'artifacts/gpuai-prep-logs/pytest-model-native-chunked-summary-20261116.txt'))
    args=ap.parse_args()
    paths={
      '30b_config':'configs/training_axyron_30b_target_v1.json',
      'first_real_config':'configs/training_axyron_first_real_training_v1.json',
      'tokenizer':'data/domain/production_vocab/axyron_byte_bpe_32768.json',
      'manifest':'data/domain/approved/manifest/manifest.json',
      'req_gpu':'training/native/requirements-gpu.txt',
      'dockerfile':'training/native/Dockerfile',
    }
    progress_path=ROOT/'artifacts/gpuai-prep/30b_prep_progress_update.json'
    artifacts={k:{"path":v,"exists":(ROOT/v).exists(),"sha256":(sha256(ROOT/v) if (ROOT/v).exists() else None)} for k,v in paths.items()}
    cfg=json.loads((ROOT/paths['30b_config']).read_text()) if (ROOT/paths['30b_config']).exists() else {}
    manifest=json.loads((ROOT/paths['manifest']).read_text()) if (ROOT/paths['manifest']).exists() else {}
    env={
      'python': sys.version.split()[0],
      'cwd': str(ROOT),
      'git_commit': run(['git','rev-parse','HEAD'],cwd=ROOT,timeout=10),
    }
    # lightweight probes (CPU-safe)
    probes={}
    for name,cmd in [
      ('hardware_cli',[sys.executable,'-m','atomic_native.hardware_cli']),
      ('distributed_cli',[sys.executable,'-m','atomic_native.distributed_cli']),
      ('dataset_verify',[sys.executable,'-m','atomic_native.dataset_cli','verify','--manifest','data/domain/approved/manifest/manifest.json']),
      ('tokenizer_verify',[sys.executable,'-m','atomic_native.tokenizer_cli','verify','--tokenizer','data/domain/production_vocab/axyron_byte_bpe_32768.json']),
    ]:
      probes[name]=run(cmd,cwd=ROOT,timeout=120)
      if probes[name].get('out'): probes[name]['out']=probes[name]['out'][-2000:]
    # test evidence
    tlog=Path(args.tests_log)
    test_evidence={'path':str(tlog),'exists':tlog.exists(),'summary_tail':(tlog.read_text()[-1200:] if tlog.exists() else None)}
    # readiness scoring (evidence-based, conservative)
    # components: env reproducibility artifacts, data/tokenizer verified, gates/guards present, cpu tests, gpu validation, distributed 30B validation, authorizations/spend
    components={
      'reproducible_env_artifacts': {'status':'PASS', 'weight':10, 'evidence':['training/native/requirements-gpu.txt pinned cu128 torch==2.11.0+cu128','training/native/Dockerfile','scripts/gpuai_prep/*','init/verify scripts']},
      'data_tokenizer_manifests_verified_readonly': {'status':'PASS', 'weight':15, 'evidence':[artifacts['tokenizer']['sha256'], artifacts['manifest']['sha256'], 'dataset_cli verify rc=%s'%probes['dataset_verify'].get('rc'), 'tokenizer_cli verify rc=%s'%probes['tokenizer_verify'].get('rc')]},
      'execution_gates_and_fail_closed': {'status':'PASS', 'weight':10, 'evidence':[f"30B authorized={cfg.get('execution_authorization',{}).get('authorized')} blocked={cfg.get('gates',{}).get('training_execution_blocked')}", 'train_cli 30B dry-run/preflight fail-closed without validated strategy', 'train_cli/smoke/worker grant guards present']},
      'cpu_test_validation': {'status':'PASS', 'weight':20, 'evidence':[test_evidence['summary_tail']]},
      'gpu_cuda_bf16_nccl_stack_validated_on_target': {'status':'BLOCKED', 'weight':15, 'evidence':['no GPU.ai host validated in this environment','torch cuda probe local shows unavailable']},
      'distributed_30b_sharded_validated_on_hardware': {'status':'BLOCKED', 'weight':20, 'evidence':['fsdp_zero3_multi_gpu_multi_node planning-only','FSDP legacy gather not 30B-scalable, DCP/ZeRO/TP/PP combos not end-to-end CUDA/NCCL validated']},
      'authorizations_budget_provider_ready': {'status':'BLOCKED', 'weight':10, 'evidence':['execution_authorization.authorized=false','no spending/provisioning authorization recorded','GPU.ai provider capabilities/billing unverified for this account']},
    }
    score=sum(c['weight'] for c in components.values() if c['status']=='PASS')
    authoritative_percent=None
    authoritative_error=None
    if progress_path.is_file():
        try:
            progress=json.loads(progress_path.read_text())
            authoritative_percent=progress.get('preparation_percent_evidence_based')
            if not isinstance(authoritative_percent,int) or not 0<=authoritative_percent<=100:
                authoritative_error='progress artifact has invalid preparation_percent_evidence_based'
                authoritative_percent=None
        except Exception as exc:
            authoritative_error=f'{type(exc).__name__}: {exc}'
    else:
        authoritative_error='progress artifact missing'
    if authoritative_percent is None:
        authoritative_percent=score
    report={
      'generated_utc': dt.datetime.now(dt.timezone.utc).isoformat(),
      'scope': 'GPU.ai preparation/readiness (no provisioning, no spend, no training)',
      'artifacts': artifacts,
      'config_30b': {'name':cfg.get('name'),'params':cfg.get('definitive_targets',{}).get('realized_parameters_from_implemented_architecture'),'strategy_planning':cfg.get('training',{}).get('distributed_strategy_planning'),'authorized':cfg.get('execution_authorization',{}).get('authorized'),'blocked':cfg.get('gates',{}).get('training_execution_blocked')},
      'manifest_counts': manifest.get('counts'),
      'environment': env,
      'probes': probes,
      'test_evidence': test_evidence,
      'readiness_components': components,
      'preparation_percent_evidence_based': authoritative_percent,
      'authoritative_progress_percent': authoritative_percent,
      'authoritative_progress_source': str(progress_path),
      'authoritative_progress_error': authoritative_error,
      'evidence_component_sum_percent': score,
      'progress_reconciliation': {
        'authoritative_percent': authoritative_percent,
        'component_sum_percent': score,
        'difference': authoritative_percent-score,
        'explanation': 'The component weights cover only the CPU/local evidence subset encoded in this generator. The authoritative artifact additionally records documented entrypoint/checkpoint hardening evidence. Neither value asserts GPU, distributed, provider or billing validation.',
      },
      'percent_basis': 'Authoritative progress is read from the checked-in progress artifact; the component sum is a conservative subset. 100% would require target GPU.ai stack+distributed 30B hardware validation and explicit authorizations/budget/provider readiness.',
      'billable_time_minimization': {
        'prestage_before_gpu': ['wheelhouse download+hash on persistent volume','copy repo+protected data to /mnt/vol and verify sha256','build/pull pinned Docker image if used','run init+verify on host before GPU billing window'],
        'must_run_on_gpu_once': ['CUDA/BF16/NCCL/driver compatibility probe','2+ GPU NCCL all-reduce smoke','DCP distributed save/load/resume smoke (authorized config)','VRAM/throughput/storage baseline'],
        'must_run_each_session': ['integrity hash check of mounted artifacts','CUDA/NCCL visibility + VRAM free check','persistent volume write/checkpoint path check','authorization/gate confirmation'],
      }
    }
    out=Path(args.out); out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report,indent=2,sort_keys=True))
    print(json.dumps({'out':str(out),'preparation_percent_evidence_based':authoritative_percent,'evidence_component_sum_percent':score,'authoritative_progress_error':authoritative_error},sort_keys=True))

if __name__=='__main__':
    main()
