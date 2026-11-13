from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from pathlib import Path


AUDITED_ENGINE_COMMIT = "7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20"
MERGE_COMMIT_PR16 = "c6e8009724eded2cb96c709bb6256b64eb43860e"
MODEL_NAME = "AXYRON ATOMIC — Autonomous Evolution Engine"
EVOLUTION_ENGINE_NAME = MODEL_NAME
MODEL_ID = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE"
HF_REPO_ID = MODEL_ID

# Progressive ladder: each entry is an independent native experiment (random init).
# Never claim weights transfer across different architecture sizes unless explicitly implemented.
DEFAULT_PROGRESSIVE_LADDER = [
    {
        "id": "probe-micro",
        "kind": "memory_probe",
        "description": "Very short probe to measure VRAM/perf before larger runs.",
        "tokenizer": {"vocab_size": 300},
        "model_config_kwargs": {"context_length": 64, "n_layers": 2, "d_model": 64, "n_heads": 4, "d_ff": 256, "dropout": 0.0},
        "training": {"steps": 2, "batch_size": 1, "grad_accum_steps": 1, "learning_rate": 3e-4, "eval_interval": 2, "eval_batches": 1, "checkpoint_interval": 1, "warmup_steps": 0, "scheduler": "cosine", "precision": "fp16", "device": "cuda", "enforce_memory_check": True, "allow_memory_override": False},
        "evaluation": {"max_new_tokens": 8},
    },
    {
        "id": "p2-64d-64ctx",
        "kind": "train",
        "description": "Small independent native training run.",
        "tokenizer": {"vocab_size": 300},
        "model_config_kwargs": {"context_length": 64, "n_layers": 2, "d_model": 64, "n_heads": 4, "d_ff": 256, "dropout": 0.0},
        "training": {"steps": 20, "batch_size": 2, "grad_accum_steps": 2, "learning_rate": 3e-4, "eval_interval": 10, "eval_batches": 1, "checkpoint_interval": 10, "warmup_steps": 2, "scheduler": "cosine", "precision": "fp16", "device": "cuda", "enforce_memory_check": True, "allow_memory_override": False},
        "evaluation": {"max_new_tokens": 16},
    },
    {
        "id": "p4-128d-128ctx",
        "kind": "train",
        "description": "Larger independent config; attempt only after previous run completes within measured headroom.",
        "tokenizer": {"vocab_size": 512},
        "model_config_kwargs": {"context_length": 128, "n_layers": 4, "d_model": 128, "n_heads": 4, "d_ff": 512, "dropout": 0.0},
        "training": {"steps": 50, "batch_size": 2, "grad_accum_steps": 4, "learning_rate": 3e-4, "eval_interval": 25, "eval_batches": 2, "checkpoint_interval": 25, "warmup_steps": 5, "scheduler": "cosine", "precision": "fp16", "device": "cuda", "enforce_memory_check": True, "allow_memory_override": False},
        "evaluation": {"max_new_tokens": 24},
    },
]


def default_plan(publish_enabled: bool = False) -> dict:
    return {
        "plan_version": "onlinegpu-progressive-v1",
        "audited_engine_commit": AUDITED_ENGINE_COMMIT,
        "merge_commit_pr16": MERGE_COMMIT_PR16,
        "model_name": MODEL_NAME,
        "evolution_engine_name": EVOLUTION_ENGINE_NAME,
        "model_id": MODEL_ID,
        "hf_repo_id": HF_REPO_ID,
        "notes": [
            "Progressive ladder selects larger configs only after measured success and VRAM headroom checks.",
            "Estimates are planning proxies, not measured peak VRAM.",
            "Do not infer model-size feasibility from a provider GPU label; determine the viable profile by a real measured OnlineGPU preflight.",
            "Different architecture sizes are independent random-init experiments unless weight-growth is explicitly implemented and verified.",
            "No pretrained weights, external tokenizers, teachers, distillation, adapters, or ATOMIC 1.1 assets.",
            "test split is never used for training or parameter selection.",
        ],
        "release_gate": {
            "model_architecture_complete": False,
            "training_and_evaluation_complete": False,
            "operator_release_approved": False,
        },
        "safety": {
            "require_onlinegpu": True,
            "provider": "onlinegpu",
            "initial_tier": "ondemand",
            "persistent_volume_mount": "/mnt/vol",
            "stop_on_oom_or_memory_failure": True,
            "stop_on_non_finite_loss": True,
            "allow_memory_override": False,
            "enforce_memory_check": True,
            "test_split_used_for_training": False,
            "manual_execution_only": True,
        },
        "publish": {
            "enabled": bool(publish_enabled),
            "repo_id": HF_REPO_ID,
            "every_n_successful_runs": 0,
            "publish_only_verified": True,
            "never_overwrite_existing_versions": True,
            "no_per_step_upload": True,
            "require_integrity_and_lineage": True,
            "token_source": "ENV_OR_PROVIDER_SECRET_STORE_ONLY",
        },
        "ladder": deepcopy(DEFAULT_PROGRESSIVE_LADDER),
    }


def stable_json_sha256(obj) -> str:
    data = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def load_json(path: str | Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path: str | Path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False), encoding="utf-8")


def validate_plan(plan: dict) -> list[str]:
    errors = []
    if plan.get("model_name") != MODEL_NAME:
        errors.append("model_name_mismatch")
    if plan.get("evolution_engine_name") != EVOLUTION_ENGINE_NAME:
        errors.append("evolution_engine_name_mismatch")
    if plan.get("model_id") != MODEL_ID or plan.get("hf_repo_id") != MODEL_ID:
        errors.append("model_repository_identity_mismatch")
    if plan.get("audited_engine_commit") != AUDITED_ENGINE_COMMIT:
        errors.append("audited_engine_commit_mismatch")
    ladder = plan.get("ladder")
    if not isinstance(ladder, list) or not ladder:
        errors.append("ladder_missing_or_empty")
        return errors
    seen = set()
    for item in ladder:
        rid = item.get("id")
        if not rid or rid in seen:
            errors.append(f"invalid_or_duplicate_ladder_id:{rid}")
        seen.add(rid)
        mc = item.get("model_config_kwargs") or {}
        for k in ("n_layers", "d_model", "n_heads", "d_ff", "context_length"):
            if not isinstance(mc.get(k), int) or mc.get(k) <= 0:
                errors.append(f"invalid_model_config:{rid}:{k}")
        tr = item.get("training") or {}
        for k in ("steps", "batch_size", "grad_accum_steps", "checkpoint_interval", "eval_interval", "eval_batches"):
            if k in tr and (not isinstance(tr.get(k), int) or tr.get(k) < 0):
                errors.append(f"invalid_training_int:{rid}:{k}")
        if tr.get("steps", 0) < 1:
            errors.append(f"invalid_steps:{rid}")
    pub = plan.get("publish") or {}
    gate = plan.get("release_gate") or {}
    if pub.get("enabled") and not all(gate.get(k) is True for k in (
        "model_architecture_complete", "training_and_evaluation_complete", "operator_release_approved"
    )):
        errors.append("hf_release_gate_not_satisfied")
    if pub.get("enabled") and not pub.get("publish_only_verified", False):
        errors.append("publish_must_require_verification")
    if pub.get("enabled") and not pub.get("never_overwrite_existing_versions", False):
        errors.append("publish_must_not_overwrite")
    if pub.get("enabled") and pub.get("no_per_step_upload") is not True:
        errors.append("publish_must_not_upload_per_step")
    return errors


def save_default_plan(path: str | Path, publish_enabled: bool = False) -> dict:
    plan = default_plan(publish_enabled=publish_enabled)
    errors = validate_plan(plan)
    if errors:
        raise ValueError("invalid_default_plan:" + ",".join(errors))
    write_json(path, plan)
    return plan
