#!/usr/bin/env bash
set -euo pipefail
# AXYRON GPU.ai verification (read-only checks; no training, no provisioning, no data mutation).
# Produces JSON/text evidence under OUT_DIR. Safe to run on prep host; GPU-specific checks become NOT_VERIFIABLE without CUDA.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${OUT_DIR:-$REPO_ROOT/artifacts/gpuai-prep-verify-$(date -u +%Y%m%dT%H%M%SZ)}"
PYTHON_BIN="${PYTHON_BIN:-python3}"
STRICT=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo) REPO_ROOT="$2"; shift 2;;
    --out) OUT_DIR="$2"; shift 2;;
    --python) PYTHON_BIN="$2"; shift 2;;
    --hashes) PROTECTED_HASHES="$2"; shift 2;;
    --strict) STRICT=1; shift;;
    *) echo "unknown arg: $1" >&2; exit 2;;
  esac
done
PROTECTED_HASHES="${PROTECTED_HASHES:-$REPO_ROOT/scripts/gpuai_prep/protected_artifacts.sha256}"
mkdir -p "$OUT_DIR"
cd "$REPO_ROOT"
export PYTHONPATH="$REPO_ROOT/training/native${PYTHONPATH:+:$PYTHONPATH}"
PASS=0; FAIL=0; WARN=0
log(){ printf '%s\n' "$*" | tee -a "$OUT_DIR/verify.log"; }
record(){ # name status detail
  "$PYTHON_BIN" - "$OUT_DIR/checks.jsonl" "$1" "$2" "$3" <<'PY'
import json,sys,datetime
p,name,status,detail=sys.argv[1],sys.argv[2],sys.argv[3],sys.argv[4]
rec={"ts":datetime.datetime.now(datetime.timezone.utc).isoformat(),"check":name,"status":status,"detail":detail}
with open(p,'a',encoding='utf-8') as f: f.write(json.dumps(rec,sort_keys=True)+"\n")
PY
}
log "AXYRON GPU.ai verify start repo=$REPO_ROOT out=$OUT_DIR"
# 1) repo/artifact integrity (protected data read-only)
for f in configs/training_axyron_30b_target_v1.json configs/training_axyron_first_real_training_v1.json data/domain/production_vocab/axyron_byte_bpe_32768.json data/domain/approved/manifest/manifest.json training/native/requirements-gpu.txt training/native/Dockerfile; do
  if [[ -f "$f" ]]; then sha256sum "$f" >> "$OUT_DIR/sha256_artifacts.txt"; record "file_present:$f" PASS "present"; PASS=$((PASS+1)); else record "file_present:$f" FAIL "missing"; FAIL=$((FAIL+1)); fi
done
if [[ -f "$PROTECTED_HASHES" ]]; then
  if (cd "$REPO_ROOT" && sha256sum -c "$PROTECTED_HASHES") > "$OUT_DIR/protected_hashes.txt" 2>&1; then
    record "protected_artifact_hashes" PASS "all pinned protected artifacts match"; PASS=$((PASS+1))
  else
    record "protected_artifact_hashes" FAIL "protected artifact hash mismatch or missing file (see protected_hashes.txt)"; FAIL=$((FAIL+1))
  fi
else
  record "protected_artifact_hashes" FAIL "checksum pin file missing: $PROTECTED_HASHES"; FAIL=$((FAIL+1))
fi
# 2) config/gates
if "$PYTHON_BIN" - <<'PY' > "$OUT_DIR/config_gate_check.json" 2>&1
import json,hashlib
p='configs/training_axyron_30b_target_v1.json'
with open(p,'rb') as handle:
    raw=handle.read()
d=json.loads(raw)
res={
 'name':d.get('name'),'authorized':d.get('execution_authorization',{}).get('authorized'),
 'blocked':d.get('gates',{}).get('training_execution_blocked'),
 'sha256':hashlib.sha256(raw).hexdigest(),
 'params':d.get('definitive_targets',{}).get('realized_parameters_from_implemented_architecture'),
 'strategy_planning':d.get('training',{}).get('distributed_strategy_planning')
}
print(json.dumps(res,indent=2,sort_keys=True))
assert res['authorized'] is False and res['blocked'] is True
PY
then
  record "config_gates_blocked" PASS "authorized=false, training_execution_blocked=true"; PASS=$((PASS+1))
else
  record "config_gates_blocked" FAIL "unexpected gate/config state (see config_gate_check.json)"; FAIL=$((FAIL+1))
fi
# 3) runtime detection
if "$PYTHON_BIN" -m atomic_native.hardware_cli > "$OUT_DIR/hardware_cli.json" 2>&1; then
  record "hardware_cli" PASS "captured"; PASS=$((PASS+1))
else
  record "hardware_cli" FAIL "command failed (see hardware_cli.json)"; FAIL=$((FAIL+1))
fi
if "$PYTHON_BIN" -m atomic_native.distributed_cli > "$OUT_DIR/distributed_cli.json" 2>&1; then
  record "distributed_cli" PASS "captured"; PASS=$((PASS+1))
else
  record "distributed_cli" FAIL "command failed (see distributed_cli.json)"; FAIL=$((FAIL+1))
fi
# 4) protected data verification CLIs (read-only)
if "$PYTHON_BIN" -m atomic_native.dataset_cli verify --manifest data/domain/approved/manifest/manifest.json > "$OUT_DIR/dataset_verify.json" 2>&1; then
  record "dataset_cli_verify" PASS "compact manifest verified"; PASS=$((PASS+1))
else
  record "dataset_cli_verify" FAIL "verification failed (see dataset_verify.json)"; FAIL=$((FAIL+1))
fi
if "$PYTHON_BIN" -m atomic_native.tokenizer_cli verify --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json > "$OUT_DIR/tokenizer_verify.json" 2>&1; then
  record "tokenizer_cli_verify" PASS "tokenizer verified"; PASS=$((PASS+1))
else
  record "tokenizer_cli_verify" FAIL "verification failed (see tokenizer_verify.json)"; FAIL=$((FAIL+1))
fi
LINEAGE_RC=0
"$PYTHON_BIN" - > "$OUT_DIR/tokenizer_lineage.json" 2>&1 <<'PY' || LINEAGE_RC=$?
import json
manifest_path='data/domain/approved/manifest/manifest.json'
sidecar_path='data/domain/production_vocab/axyron_byte_bpe_32768.json.manifest.json'
with open(manifest_path,encoding='utf-8') as handle:
    manifest=json.load(handle)
with open(sidecar_path,encoding='utf-8') as handle:
    sidecar=json.load(handle)
current={'manifest_sha256':manifest.get('manifest_sha256'),
         'train_split_sha256':manifest.get('splits',{}).get('train',{}).get('sha256')}
recorded={'manifest_sha256':sidecar.get('manifest_sha256'),
          'train_split_sha256':sidecar.get('train_split_sha256')}
match=current==recorded
print(json.dumps({'match':match,'current':current,'recorded':recorded},indent=2,sort_keys=True))
raise SystemExit(0 if match else 2)
PY
if [[ $LINEAGE_RC -eq 0 ]]; then
  record "tokenizer_manifest_lineage" PASS "sidecar matches current manifest/train split"; PASS=$((PASS+1))
elif [[ $LINEAGE_RC -eq 2 ]]; then
  record "tokenizer_manifest_lineage" WARN "tokenizer sidecar records a historical manifest/train split; tokenizer may be valid but provenance is older and must not be rebuilt without authorization"; WARN=$((WARN+1))
else
  record "tokenizer_manifest_lineage" FAIL "cannot compare tokenizer sidecar lineage (see tokenizer_lineage.json)"; FAIL=$((FAIL+1))
fi
# 5) torch/cuda/bf16/nccl quick probe (no GPU ops beyond queries)
if "$PYTHON_BIN" - > "$OUT_DIR/torch_probe.json" 2>&1 <<'PY'
import json
try:
 import torch
 cuda=torch.cuda.is_available(); n=torch.cuda.device_count() if cuda else 0
 out={
  'torch':torch.__version__, 'torch_cuda':getattr(torch.version,'cuda',None),
  'cuda_available':cuda, 'device_count':n,
  'bf16_supported': (torch.cuda.is_bf16_supported() if cuda else None),
  'nccl_version': (torch.cuda.nccl.version() if (cuda and n>0) else None),
  'cudnn': (torch.backends.cudnn.version() if hasattr(torch.backends,'cudnn') else None),
 }
except Exception as e:
 out={'torch':None,'error':str(e)}
print(json.dumps(out,indent=2,sort_keys=True))
PY
then
  if "$PYTHON_BIN" -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d.get("cuda_available") else 2)' "$OUT_DIR/torch_probe.json" 2>/dev/null; then
    record "cuda_available" PASS "CUDA visible"; PASS=$((PASS+1))
  else
    record "cuda_available" WARN "CUDA not visible (expected on CPU prep host; BLOCKER on GPU.ai host)"; WARN=$((WARN+1))
  fi
else
  record "torch_probe" FAIL "torch probe command failed (see torch_probe.json)"; FAIL=$((FAIL+1))
  record "cuda_available" WARN "CUDA not verified because torch probe failed"; WARN=$((WARN+1))
fi
# 6) train_cli dry-run/preflight guards (expected behavior)
# 30B must fail closed without validated explicit strategy (guard correctness)
if "$PYTHON_BIN" -m atomic_native.train_cli --profile 30B --manifest data/domain/approved/manifest/manifest.json --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json --out-dir "$OUT_DIR/_tmp_30b_preflight" --device cpu --preflight > "$OUT_DIR/train_cli_30b_preflight.out" 2>&1; then
  RC30=0
else
  RC30=$?
fi
if [[ $RC30 -ne 0 ]]; then record "train_cli_30b_preflight_guard" PASS "fail-closed as expected (rc=$RC30)"; PASS=$((PASS+1)); else record "train_cli_30b_preflight_guard" WARN "unexpected PASS (guard may be weakened)"; WARN=$((WARN+1)); fi
if "$PYTHON_BIN" -m atomic_native.train_cli --profile 1B --manifest data/domain/approved/manifest/manifest.json --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json --out-dir "$OUT_DIR/_tmp_1b_dryrun" --device cpu --dry-run > "$OUT_DIR/train_cli_1b_dryrun.json" 2>&1; then
  record "train_cli_1b_dryrun" PASS "plan generated (CPU)"; PASS=$((PASS+1))
else
  record "train_cli_1b_dryrun" FAIL "dry-run failed (see train_cli_1b_dryrun.json)"; FAIL=$((FAIL+1))
fi
rm -rf "$OUT_DIR/_tmp_30b_preflight" "$OUT_DIR/_tmp_1b_dryrun" 2>/dev/null || true
# 7) pytest availability (not run by default)
if "$PYTHON_BIN" -m pytest --version > "$OUT_DIR/pytest_version.txt" 2>&1; then record "pytest_available" PASS "installed"; PASS=$((PASS+1)); else record "pytest_available" WARN "pytest missing"; WARN=$((WARN+1)); fi
# summary
"$PYTHON_BIN" - "$OUT_DIR/checks.jsonl" "$OUT_DIR/summary.json" "$PASS" "$FAIL" "$WARN" <<'PY'
import json,sys
checks_p, out_p, p,f,w = sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4]),int(sys.argv[5])
items=[]
try:
  with open(checks_p) as fh:
    for line in fh:
      if line.strip(): items.append(json.loads(line))
except FileNotFoundError:
  pass
summary={"pass":p,"fail":f,"warn":w,"checks":len(items)}
with open(out_p,'w') as fh: json.dump(summary,fh,indent=2,sort_keys=True)
print(json.dumps(summary,sort_keys=True))
PY
log "VERIFY_DONE out=$OUT_DIR"
if [[ $STRICT -eq 1 && $FAIL -gt 0 ]]; then exit 1; fi
exit 0
