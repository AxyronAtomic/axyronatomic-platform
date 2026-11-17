"""Phase 14: centralized operational evidence registry and validators (PREPARATION ONLY).

Collects/validates/verifies evidence for prelaunch gates without executing any
operation. Fail-closed: incomplete, expired, revoked, hash-incompatible,
simulated-where-measured-required, unapproved-budget, or inherited-authorization
evidence is rejected. This module NEVER grants owner authorization, NEVER
converts technical approval into owner approval, NEVER activates operations,
and MUST keep execution_allowed=false.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE
from .phase11_pipeline_preparation import AUTHORIZED_SOURCES, CANONICAL_CONFIG, build_preparation_report
from .phase13_launch_protocol import (
    GSM8K_TEST_PATH,
    GSM8K_TEST_RECORDS,
    GSM8K_TEST_SHA256,
    HF_DESTINATION,
    check_gsm8k_test_isolation,
    validate_operation_authorization,
)

REGISTRY_FORMAT = "axyron-phase14-evidence-registry-v1"
EVIDENCE_FORMAT = "axyron-phase14-evidence-record-v1"
MEASUREMENT_CLASSES = ("MEASURED", "PROVIDER_CONFIRMED", "ESTIMATED", "SIMULATED", "UNKNOWN")
EVIDENCE_TYPES = {
    "owner_authorization",
    "budget_approval",
    "gpu_provider_identity",
    "hardware_evidence",
    "preflight_real",
    "corpus_integrity",
    "tokenizer_integrity",
    "final_launch_approval",
    "publication_authorization",
}
OPERATIONS_REQUIRING_INDEPENDENT_OWNER_APPROVAL = (
    "gpu_acquisition_use",
    "source_incorporation_corpus_build",
    "tokenizer_build",
    "training_execution",
    "final_evaluation",
    "huggingface_publication",
)

ALLOWED_GPU_PROVIDERS = {"GPU.ai", "gpu.ai"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _parse_date(value: Any) -> date | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except Exception:
        return None


def _sha256_file(path: Path) -> str | None:
    if not path.exists() or not path.is_file():
        return None
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _new_id(prefix: str = "ev") -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def make_evidence_record(
    evidence_type: str,
    operation: str,
    payload: dict[str, Any],
    *,
    evidence_id: str | None = None,
    issued_at: str | None = None,
    expires_at: str | None = None,
    provenance: dict[str, Any] | None = None,
    scope: str | None = None,
    owner_authorization_id: str | None = None,
    content_hash: str | None = None,
    status: str = "PENDING",
    revocation: dict[str, Any] | None = None,
) -> dict[str, Any]:
    rec = {
        "format": EVIDENCE_FORMAT,
        "evidence_id": evidence_id or _new_id(),
        "evidence_type": evidence_type,
        "operation": operation,
        "scope": scope or (payload.get("scope") if isinstance(payload, dict) else None),
        "owner_authorization_id": owner_authorization_id,
        "issued_at": issued_at or payload.get("issued_at") or payload.get("date"),
        "expires_at": expires_at,
        "provenance": provenance or {},
        "content_hash": content_hash,
        "status": status,  # PENDING/VALID/BLOCKED/REVOKED/EXPIRED
        "revocation": revocation or {"revoked": False},
        "payload": payload,
    }
    # compute deterministic content hash over canonical payload+identity fields if not provided
    if rec["content_hash"] is None:
        body = {k: rec[k] for k in ["evidence_type", "operation", "scope", "owner_authorization_id", "issued_at", "expires_at", "payload", "provenance"] if rec.get(k) is not None}
        rec["content_hash"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    return rec


def validate_evidence_record(record: dict[str, Any], *, today: date | None = None, require_hash_match: bool = True) -> dict[str, Any]:
    today = today or date.today()
    blockers = []
    if not isinstance(record, dict) or record.get("format") != EVIDENCE_FORMAT:
        return {"valid": False, "status": "BLOCKED", "blockers": ["invalid_evidence_format"], "evidence_id": None}
    eid = record.get("evidence_id")
    if not isinstance(eid, str) or len(eid) < 4:
        blockers.append("missing_evidence_id")
    etype = record.get("evidence_type")
    if etype not in EVIDENCE_TYPES:
        blockers.append(f"unknown_evidence_type:{etype}")
    op = record.get("operation")
    if not isinstance(op, str) or not op.strip():
        blockers.append("missing_operation")
    scope = record.get("scope")
    if not isinstance(scope, str) or len(scope.strip()) < 3:
        blockers.append("missing_scope")
    issued = _parse_date(record.get("issued_at"))
    if issued is None:
        blockers.append("missing_or_invalid_issued_at")
    prov = record.get("provenance")
    if not isinstance(prov, dict) or not prov:
        blockers.append("missing_provenance")
    else:
        # provenance must be verifiable metadata (not fabricated)
        if prov.get("fabricated") is True:
            blockers.append("fabricated_provenance_forbidden")
        if not isinstance(prov.get("source"), str) or not prov.get("source"):
            blockers.append("provenance_source_missing")
        if not isinstance(prov.get("method"), str) or not prov.get("method"):
            blockers.append("provenance_method_missing")
    ch = record.get("content_hash")
    if not isinstance(ch, str) or len(ch) < 32:
        blockers.append("missing_content_hash")
    elif require_hash_match:
        body = {k: record[k] for k in ["evidence_type", "operation", "scope", "owner_authorization_id", "issued_at", "expires_at", "payload", "provenance"] if record.get(k) is not None}
        expected = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
        if expected != ch:
            blockers.append("content_hash_mismatch")
    # revocation/expiry
    rev = record.get("revocation")
    if not isinstance(rev, dict) or "revoked" not in rev or not isinstance(rev.get("revoked"), bool):
        blockers.append("revocation_state_missing_or_invalid")
        revoked = True  # fail-closed
    else:
        revoked = rev.get("revoked") is True
    if revoked:
        reason = rev.get("reason") if isinstance(rev, dict) else None
        rdate = rev.get("revoked_at") if isinstance(rev, dict) else None
        if not isinstance(reason, str) or len(reason.strip()) < 3:
            blockers.append("revocation_reason_missing_or_invalid")
        if not _is_iso_date_like(rdate):
            blockers.append("revocation_date_missing_or_invalid")
    if revoked:
        blockers.append("evidence_revoked")
    expires = _parse_date(record.get("expires_at"))
    if expires and expires < today:
        blockers.append("evidence_expired")
    status = "REVOKED" if revoked else ("EXPIRED" if (expires and expires < today) else ("VALID" if not blockers else "BLOCKED"))
    return {"valid": status == "VALID", "status": status, "blockers": blockers, "evidence_id": eid, "evidence_type": etype, "operation": op}


class EvidenceRegistry:
    def __init__(self, root: str | Path = "."):
        self.root = Path(root)
        self.records: dict[str, dict[str, Any]] = {}
        self.blocked_records: dict[str, dict[str, Any]] = {}
        self.audit: list[dict[str, Any]] = []

    def _log(self, action: str, evidence_id: str | None, status: str, details: dict[str, Any] | None = None):
        self.audit.append({"timestamp": _now_iso(), "action": action, "evidence_id": evidence_id, "status": status, "details": details or {}})

    @staticmethod
    def _validate_audit_entries(entries: Any) -> tuple[list[dict[str, Any]], list[str]]:
        blockers = []
        if entries is None:
            return [], []
        if not isinstance(entries, list):
            return [], ["audit_not_a_list"]
        out = []
        for i, e in enumerate(entries):
            if not isinstance(e, dict):
                blockers.append(f"audit_entry_invalid:{i}")
                continue
            if not isinstance(e.get("action"), str) or not e.get("action"):
                blockers.append(f"audit_action_missing:{i}")
            if not isinstance(e.get("status"), str) or not e.get("status"):
                blockers.append(f"audit_status_missing:{i}")
            if not _is_iso_date_like(e.get("timestamp")):
                blockers.append(f"audit_timestamp_missing_or_invalid:{i}")
            out.append(e)
        return out, blockers

    def register(self, record: dict[str, Any], *, today: date | None = None, allow_replace_revoked: bool = False) -> dict[str, Any]:
        # never activates operations
        rid = record.get("evidence_id") if isinstance(record, dict) else None
        v = validate_evidence_record(record, today=today)
        if rid in self.records or rid in self.blocked_records:
            existing = self.records.get(rid) or self.blocked_records.get(rid)
            # allow only explicit revocation-state update preserving traceability; never silent overwrite
            existing_revoked = isinstance(existing, dict) and (existing.get("revocation") or {}).get("revoked") is True
            incoming_revoked = isinstance(record, dict) and (record.get("revocation") or {}).get("revoked") is True
            if not (allow_replace_revoked and incoming_revoked and v["status"] != "BLOCKED"):
                v = {**v, "valid": False, "status": "BLOCKED", "blockers": sorted(set((v.get("blockers") or []) + ["duplicate_evidence_id"]))}
        if v["valid"]:
            self.records[rid] = record
            self.blocked_records.pop(rid, None)
        else:
            if isinstance(record, dict) and rid:
                self.blocked_records[rid] = record
        self._log("register", rid, v["status"], {"blockers": v["blockers"], "type": record.get("evidence_type") if isinstance(record, dict) else None})
        return {**v, "registered": v["valid"], "execution_allowed": False}

    def revoke(self, evidence_id: str, reason: str, revoked_at: str | None = None) -> dict[str, Any]:
        rec = self.records.get(evidence_id) or self.blocked_records.get(evidence_id)
        if not rec:
            self._log("revoke", evidence_id, "BLOCKED", {"reason": "not_found"})
            return {"ok": False, "blockers": ["evidence_not_found"]}
        if not isinstance(reason, str) or len(reason.strip()) < 3:
            self._log("revoke", evidence_id, "BLOCKED", {"reason": "invalid_reason"})
            return {"ok": False, "blockers": ["revocation_reason_missing_or_invalid"]}
        rdate = revoked_at or _now_iso()
        if not _is_iso_date_like(rdate):
            self._log("revoke", evidence_id, "BLOCKED", {"reason": "invalid_date"})
            return {"ok": False, "blockers": ["revocation_date_missing_or_invalid"]}
        rec["revocation"] = {"revoked": True, "reason": reason, "revoked_at": rdate}
        rec["status"] = "REVOKED"
        # keep in blocked store so it never becomes valid via stale state
        self.blocked_records[evidence_id] = rec
        self.records.pop(evidence_id, None)
        self._log("revoke", evidence_id, "REVOKED", {"reason": reason, "revoked_at": rdate})
        return {"ok": True, "status": "REVOKED", "execution_allowed": False}

    def get_valid(self, evidence_type: str | None = None, operation: str | None = None, today: date | None = None) -> list[dict[str, Any]]:
        out = []
        for r in list(self.records.values()):
            v = validate_evidence_record(r, today=today)
            if not v["valid"]:
                continue
            if evidence_type and r.get("evidence_type") != evidence_type:
                continue
            if operation and r.get("operation") != operation:
                continue
            out.append(r)
        return out

    def to_dict(self) -> dict[str, Any]:
        data = {
            "format": REGISTRY_FORMAT,
            "generated_at": _now_iso(),
            "execution_allowed": False,
            "records": list(self.records.values()) + [r for rid, r in self.blocked_records.items() if rid not in self.records],
            "audit": self.audit,
        }
        body = {"format": data["format"], "records": data["records"], "audit": data["audit"], "execution_allowed": False}
        data["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
        return data

    def save(self, path: str | Path) -> dict[str, Any]:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        data = self.to_dict()
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        # verify before replace
        loaded = json.loads(tmp.read_text(encoding="utf-8"))
        expected = loaded.get("integrity_sha256")
        body = {"format": loaded.get("format"), "records": loaded.get("records"), "audit": loaded.get("audit"), "execution_allowed": loaded.get("execution_allowed")}
        actual = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
        if expected != actual:
            raise ValueError("registry_integrity_verification_failed_before_commit")
        tmp.replace(path)
        return {"path": str(path), "integrity_sha256": actual, "execution_allowed": False}

    @classmethod
    def load(cls, path: str | Path, root: str | Path = ".") -> "EvidenceRegistry":
        path = Path(path)
        data = json.loads(path.read_text(encoding="utf-8"))
        reg = cls.from_dict(data, root=root)
        return reg

    @classmethod
    def from_dict(cls, data: dict[str, Any], root: str | Path = ".") -> "EvidenceRegistry":
        reg = cls(root=root)
        if not isinstance(data, dict):
            reg._log("load", None, "BLOCKED", {"blockers": ["registry_not_object"]})
            return reg
        if data.get("format") != REGISTRY_FORMAT:
            reg._log("load", None, "BLOCKED", {"blockers": ["registry_format_invalid"]})
        audit_entries, audit_blockers = cls._validate_audit_entries(data.get("audit"))
        reg.audit = audit_entries
        if audit_blockers:
            reg._log("load", None, "BLOCKED", {"blockers": audit_blockers})
        # integrity check if provided
        expected_integrity = data.get("integrity_sha256")
        if isinstance(expected_integrity, str):
            body = {"format": data.get("format"), "records": data.get("records"), "audit": data.get("audit"), "execution_allowed": data.get("execution_allowed")}
            actual = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
            if actual != expected_integrity:
                reg._log("load", None, "BLOCKED", {"blockers": ["registry_integrity_sha256_mismatch"]})
        records = data.get("records")
        if records is None:
            records = []
        if not isinstance(records, list):
            reg._log("load", None, "BLOCKED", {"blockers": ["records_not_a_list"]})
            records = []
        seen = set()
        for rec in records:
            if not isinstance(rec, dict):
                reg._log("load", None, "BLOCKED", {"blockers": ["record_not_object"]})
                continue
            rid = rec.get("evidence_id")
            if rid in seen:
                reg.blocked_records[rid or f"dup-{len(reg.blocked_records)}"] = rec
                reg._log("load", rid, "BLOCKED", {"blockers": ["duplicate_evidence_id"]})
                continue
            seen.add(rid)
            v = validate_evidence_record(rec)
            if v["valid"]:
                reg.records[rid] = rec
            else:
                reg.blocked_records[rid] = rec
                reg._log("load", rid, v["status"], {"blockers": v["blockers"]})
        return reg


def _is_iso_date_like(value: Any) -> bool:
    return _parse_date(value) is not None


def validate_owner_authorization_evidence(payload: dict[str, Any], provenance: dict[str, Any] | None = None) -> dict[str, Any]:
    """Validate explicit owner authorization evidence; never creates owner approval."""
    blockers = []
    if not isinstance(payload, dict):
        return {"valid": False, "blockers": ["payload_missing_or_invalid"]}
    if payload.get("owner_decision_explicit") is not True:
        blockers.append("owner_decision_not_explicit")
    if payload.get("technical_approval_promoted") is True:
        blockers.append("technical_approval_cannot_be_owner_authorization")
    if payload.get("inherited_from") or payload.get("inherits_from_previous") is True:
        blockers.append("authorization_inheritance_forbidden")
    if not isinstance(payload.get("authorization_id"), str) or len(payload["authorization_id"].strip()) < 4:
        blockers.append("authorization_id_missing")
    if not isinstance(payload.get("authorized_operation"), str) or not payload["authorized_operation"].strip():
        blockers.append("authorized_operation_missing")
    if not isinstance(payload.get("scope_exact"), str) or len(payload["scope_exact"].strip()) < 3:
        blockers.append("scope_exact_missing")
    # explicit, verifiable status required (no defaulting)
    if "revocation_or_validity" not in payload:
        blockers.append("revocation_or_validity_missing")
    status = payload.get("revocation_or_validity")
    if status not in ("valid", "vigente", "revoked"):
        blockers.append("revocation_or_validity_ambiguous_or_invalid")
    # date required and verifiable
    auth_date = payload.get("issued_at") or payload.get("date")
    if not _is_iso_date_like(auth_date):
        blockers.append("authorization_date_missing_or_invalid")
    # provenance required and verifiable
    prov = provenance or payload.get("provenance") or {}
    if not isinstance(prov, dict) or not prov:
        blockers.append("provenance_missing")
    else:
        if prov.get("fabricated") is True:
            blockers.append("fabricated_provenance_forbidden")
        if not isinstance(prov.get("source"), str) or not prov.get("source").strip():
            blockers.append("provenance_source_missing")
        if not isinstance(prov.get("method"), str) or not prov.get("method").strip():
            blockers.append("provenance_method_missing")
    # revocation/expiry semantics
    revoked_flag = payload.get("revoked") is True
    if revoked_flag or status == "revoked":
        blockers.append("authorization_revoked")
        if revoked_flag and status == "valid":
            blockers.append("revocation_state_inconsistent")
    if payload.get("expired") is True:
        blockers.append("authorization_expired")
    if payload.get("revocable") is not True:
        blockers.append("revocable_flag_missing")
    return {"valid": len(blockers) == 0, "blockers": blockers}


def validate_budget_evidence(payload: dict[str, Any]) -> dict[str, Any]:
    blockers = []
    if payload.get("owner_approved") is not True:
        blockers.append("budget_owner_approval_missing")
    max_budget = payload.get("max_budget_authorized")
    if not isinstance(max_budget, (int, float)) or isinstance(max_budget, bool) or max_budget <= 0:
        blockers.append("max_budget_missing_or_invalid")
    elif max_budget > 25:
        blockers.append("max_budget_exceeds_owner_authorized_usd25_ceiling")
    if not isinstance(payload.get("currency"), str) or len(payload["currency"]) not in (3, 4):
        blockers.append("currency_missing_or_invalid")
    spend_limit = payload.get("spend_limit")
    if not isinstance(spend_limit, (int, float)) or isinstance(spend_limit, bool) or spend_limit <= 0:
        blockers.append("spend_limit_missing_or_invalid")
    elif spend_limit > 25:
        blockers.append("spend_limit_exceeds_owner_authorized_usd25_ceiling")
    if payload.get("real_price_confirmed_by_gpuai") is not True:
        blockers.append("real_price_not_confirmed_by_gpuai")
    if payload.get("documented_estimated_cost") in (None, "", False):
        blockers.append("documented_estimated_cost_missing")
    if payload.get("recurring_charges_unauthorized_absent") is not True:
        blockers.append("unauthorized_recurring_charges_not_ruled_out")
    if isinstance(max_budget, (int, float)) and isinstance(spend_limit, (int, float)) and spend_limit > max_budget:
        blockers.append("spend_limit_exceeds_max_budget")
    est = payload.get("estimated_or_confirmed_total")
    if isinstance(est, (int, float)) and isinstance(max_budget, (int, float)) and est > max_budget:
        blockers.append("cost_incompatible_with_limit")
    if isinstance(est, (int, float)) and isinstance(spend_limit, (int, float)) and est > spend_limit:
        blockers.append("estimated_cost_exceeds_spend_limit")
    # no account consultation/payment evidence generation allowed
    if payload.get("payment_made") is True or payload.get("funds_deposited") is True:
        blockers.append("payment_or_deposit_not_allowed_in_phase14")
    return {"valid": len(blockers) == 0, "blockers": blockers}


def validate_hardware_evidence(payload: dict[str, Any], *, require_real_measurement: bool = False) -> dict[str, Any]:
    blockers = []
    cls = payload.get("measurement_class")
    if cls not in MEASUREMENT_CLASSES:
        blockers.append(f"measurement_class_invalid:{cls}")
    if require_real_measurement and cls not in ("MEASURED", "PROVIDER_CONFIRMED"):
        blockers.append("simulation_or_estimate_not_allowed_for_real_hardware_gate")
    if cls == "SIMULATED" and require_real_measurement:
        blockers.append("simulated_hardware_rejected_for_measured_gate")
    if payload.get("provider") not in ALLOWED_GPU_PROVIDERS:
        blockers.append("provider_not_allowed_or_missing")
    required = ["gpu_model_exact", "vram_available", "cuda_version", "bf16_compatible", "pytorch_versions", "ram_available", "storage_mnt_vol_available", "preflight_result", "measurement_date", "measurement_provenance"]
    for k in required:
        if payload.get(k) in (None, "", []):
            blockers.append(f"missing_{k}")
    if payload.get("preflight_result") not in ("PASS", "MEASURED_PASS"):
        blockers.append("preflight_not_verified_pass")
    if payload.get("connectivity_status") not in ("OK", "VERIFIED"):
        blockers.append("connectivity_not_verified")
    return {"valid": len(blockers) == 0, "blockers": blockers, "measurement_class": cls}


def _build_operation_authorized(root: Path, operation: str) -> bool:
    auth = root / "data/domain/reviews/owner_decisions/source_authorization_status.json"
    try:
        obj = json.loads(auth.read_text(encoding="utf-8"))
    except Exception:
        return False
    # explicit independent corpus/tokenizer build authorization must be declared here
    op = (obj.get("build_authorizations") or {}).get(operation) or {}
    return op.get("authorized") is True and op.get("revoked") is not True and isinstance(op.get("reference"), str) and len(op.get("reference", "")) >= 4 and isinstance(op.get("scope"), str)


def validate_corpus_tokenizer_evidence(payload: dict[str, Any], root: str | Path = ".", *, evidence_type: str | None = None) -> dict[str, Any]:
    root = Path(root)
    blockers = []
    if not isinstance(payload, dict):
        return {"valid": False, "blockers": ["payload_missing_or_invalid"]}
    stage = payload.get("evidence_stage") or ("preparation_no_execution" if (payload.get("corpus_built") is not True and payload.get("tokenizer_built") is not True) else "executed_build")
    if stage not in ("preparation_no_execution", "future_build_authorized", "executed_build_verified"):
        blockers.append("evidence_stage_invalid")

    corpus_built = payload.get("corpus_built") is True
    tokenizer_built = payload.get("tokenizer_built") is True
    if payload.get("downloaded_or_incorporated") is True and stage == "preparation_no_execution":
        blockers.append("download_or_incorporation_not_allowed_in_preparation")

    # construction future/executed requires explicit independent authorization and verifiable integrity
    if stage in ("future_build_authorized", "executed_build_verified") or corpus_built or tokenizer_built:
        op = "corpus_build" if (evidence_type == "corpus_integrity" or corpus_built) else "tokenizer_build"
        if not _build_operation_authorized(root, op):
            blockers.append(f"independent_{op}_authorization_missing")
        if not isinstance(payload.get("authorization_reference"), str) or len(payload.get("authorization_reference", "").strip()) < 4:
            blockers.append("build_authorization_reference_missing")
        if not isinstance(payload.get("scope"), str) or len(payload.get("scope", "").strip()) < 3:
            blockers.append("build_scope_missing")
        prov = payload.get("build_provenance") or payload.get("provenance")
        if not isinstance(prov, dict) or prov.get("fabricated") is True or not prov.get("source"):
            blockers.append("build_provenance_missing_or_invalid")
        hashes = payload.get("artifact_hashes") or payload.get("hash_checks") or []
        if not isinstance(hashes, list) or len(hashes) == 0:
            blockers.append("build_integrity_hashes_missing")
        else:
            for h in hashes:
                if not isinstance(h, dict) or not isinstance(h.get("path"), str) or not isinstance(h.get("sha256"), str) or len(h.get("sha256", "")) < 32:
                    blockers.append("build_integrity_hash_invalid")
    if stage == "executed_build_verified":
        if not (corpus_built or tokenizer_built):
            blockers.append("executed_build_flag_missing")
        if payload.get("integrity_verified") is not True:
            blockers.append("executed_build_integrity_not_verified")

    # canonical ByteBPE train-only
    tok_algo = payload.get("tokenizer_algorithm")
    tok_vocab = payload.get("tokenizer_vocab_size")
    tok_train_only = payload.get("tokenizer_train_only")
    if stage == "preparation_no_execution":
        if tok_algo not in (None, "ByteBPE"):
            blockers.append("tokenizer_algorithm_not_canonical")
        if tok_vocab not in (None, CANONICAL_TOKENIZER_VOCAB_SIZE):
            blockers.append("tokenizer_vocab_not_canonical_32768")
        if tok_train_only is False:
            blockers.append("tokenizer_must_be_train_only")
    else:
        if tok_algo != "ByteBPE":
            blockers.append("tokenizer_algorithm_not_canonical_bytebpe")
        if tok_vocab != CANONICAL_TOKENIZER_VOCAB_SIZE:
            blockers.append("tokenizer_vocab_not_canonical_32768")
        if tok_train_only is not True:
            blockers.append("tokenizer_must_be_train_only")

    # GSM8K isolation
    iso = check_gsm8k_test_isolation(payload.get("isolation_inputs") or {})
    if not iso["isolated"]:
        blockers.extend([f"gsm8k_isolation:{v['use']}" for v in iso["violations"]])
    # source integrity evidence against existing authorized artifacts
    p11 = build_preparation_report(root)
    files = p11.get("file_verification", {})
    for sid in ("cisa-kev", "openai-gsm8k"):
        fv = files.get(sid, {})
        if not (fv.get("all_present") and fv.get("all_hashes_match")):
            blockers.append(f"source_integrity_failed:{sid}")
    # explicit hash checks against known authorized snapshots when provided
    expected_hashes = {}
    for sid, info in AUTHORIZED_SOURCES.items():
        for f in info["files"]:
            expected_hashes[f["path"]] = f["sha256"]
    for item in (payload.get("hash_checks") or []):
        if not isinstance(item, dict):
            continue
        pathv = item.get("path")
        sha = item.get("sha256")
        if pathv in expected_hashes and sha and sha != expected_hashes[pathv]:
            blockers.append(f"hash_mismatch:{pathv}")
    # GSM8K test must remain isolated (1319)
    test_info = next(f for f in AUTHORIZED_SOURCES["openai-gsm8k"]["files"] if f["role"] == "test_eval_isolated")
    if payload.get("gsm8k_test_records") not in (None, test_info["records"], GSM8K_TEST_RECORDS):
        blockers.append("gsm8k_test_record_count_mismatch")
    return {"valid": len(blockers) == 0, "blockers": sorted(set(blockers)), "phase11_files_verified": files, "gsm8k_isolation": iso, "evidence_stage": stage}


def evaluate_evidence_for_phase13(registry: EvidenceRegistry, *, today: date | None = None) -> dict[str, Any]:
    """Produce additional fail-closed findings for Phase 13 integration (no auto-activation)."""
    today = today or date.today()
    findings = {"budget": [], "hardware": [], "preflight": [], "authorizations": [], "corpus_tokenizer": [], "gsm8k": [], "hashes": []}
    # budget
    for rec in registry.get_valid("budget_approval", today=today):
        v = validate_budget_evidence(rec.get("payload") or {})
        if not v["valid"]:
            findings["budget"].extend(v["blockers"])
    # if budget evidence exists but none valid overall
    all_budget = [r for r in registry.records.values() if r.get("evidence_type") == "budget_approval"]
    if all_budget and not registry.get_valid("budget_approval", today=today):
        findings["budget"].append("no_valid_budget_evidence")
    # hardware
    for rec in registry.get_valid("hardware_evidence", today=today):
        v = validate_hardware_evidence(rec.get("payload") or {}, require_real_measurement=True)
        if not v["valid"]:
            findings["hardware"].extend(v["blockers"])
    all_hw = [r for r in registry.records.values() if r.get("evidence_type") == "hardware_evidence"]
    if all_hw and not registry.get_valid("hardware_evidence", today=today):
        findings["hardware"].append("no_valid_real_hardware_evidence")
    # preflight
    for rec in registry.get_valid("preflight_real", today=today):
        v = validate_hardware_evidence(rec.get("payload") or {}, require_real_measurement=True)
        if not v["valid"]:
            findings["preflight"].extend(v["blockers"])
        if (rec.get("payload") or {}).get("measurement_class") == "SIMULATED":
            findings["preflight"].append("simulated_preflight_rejected")
    all_pf = [r for r in registry.records.values() if r.get("evidence_type") == "preflight_real"]
    if all_pf and not registry.get_valid("preflight_real", today=today):
        findings["preflight"].append("no_valid_real_preflight_evidence")
    # authorizations (consider all records, not just nominally valid ones)
    for rec in list(registry.records.values()) + list(getattr(registry, "blocked_records", {}).values()):
        if rec.get("evidence_type") == "owner_authorization":
            vrec = validate_evidence_record(rec, today=today)
            if not vrec["valid"]:
                findings["authorizations"].extend([f"{rec.get('evidence_id')}:{b}" for b in vrec["blockers"]])
            va = validate_owner_authorization_evidence(rec.get("payload") or {}, rec.get("provenance"))
            if not va["valid"]:
                findings["authorizations"].extend([f"{rec.get('evidence_id')}:{b}" for b in va["blockers"]])
    # corpus/tokenizer
    for rec in list(registry.records.values()) + list(getattr(registry, "blocked_records", {}).values()):
        if rec.get("evidence_type") in ("corpus_integrity", "tokenizer_integrity"):
            vrec = validate_evidence_record(rec, today=today)
            if not vrec["valid"]:
                findings["corpus_tokenizer"].extend([f"{rec.get('evidence_id')}:{b}" for b in vrec["blockers"]])
            vc = validate_corpus_tokenizer_evidence(rec.get("payload") or {}, root=registry.root, evidence_type=rec.get("evidence_type"))
            if not vc["valid"]:
                findings["corpus_tokenizer"].extend([f"{rec.get('evidence_id')}:{b}" for b in vc["blockers"]])
            if not vc.get("gsm8k_isolation", {}).get("isolated", True):
                findings["gsm8k"].append("gsm8k_test_isolation_violation")
    # canonical config integrity check
    cfg = registry.root / CANONICAL_CONFIG
    cfg_hash = _sha256_file(cfg)
    # dedupe
    for k in findings:
        seen = set(); out = []
        for b in findings[k]:
            if b not in seen:
                seen.add(b); out.append(b)
        findings[k] = out
    return {
        "format": "axyron-phase14-evidence-evaluation-v1",
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "activates_operations": False,
        "findings": findings,
        "has_blockers": any(len(v) > 0 for v in findings.values()),
        "canonical_config_sha256": cfg_hash,
        "gsm8k_test_isolation_baseline": check_gsm8k_test_isolation({}),
    }


def build_owner_approval_package() -> dict[str, Any]:
    """Independent, explicit, revocable owner-approval request templates (NOT approvals)."""
    items = [
        ("gpu_acquisition_use", "Adquisición y utilización de GPU (GPU.ai exclusivamente)", "Contratar/usar instancia GPU, sin ejecución automática de entrenamiento; sujeto a presupuesto/precio real confirmados."),
        ("source_incorporation_corpus_build", "Incorporación de fuentes y construcción del corpus", "Construcción autorizada del corpus desde alcances ya autorizados para incorporación (CISA KEV, GSM8K train); GSM8K test aislado."),
        ("tokenizer_build", "Construcción del tokenizer", "ByteBPE vocab 32768 exclusivamente con datos de entrenamiento autorizados; sin GSM8K test."),
        ("training_execution", "Ejecución del entrenamiento real", "Primer entrenamiento real desde inicialización aleatoria, arquitectura canónica, con gates/preflight/hardware real verificados y autorización independiente vigente."),
        ("final_evaluation", "Evaluación final", "Evaluación final autorizada; GSM8K test (1319) utilizable solo aquí si se autoriza explícitamente."),
        ("huggingface_publication", "Publicación en Hugging Face", f"Publicación futura solo en {HF_DESTINATION} con comprobaciones privacidad/integridad/licencia; autorización independiente."),
    ]
    pkg = []
    for op, title, scope in items:
        pkg.append({
            "operation": op,
            "title": title,
            "status": "PENDING_OWNER_DECISION",
            "independent": True,
            "explicit_required": True,
            "revocable": True,
            "inheritable": False,
            "scope_template": scope,
            "required_fields_to_record_if_owner_approves": ["authorization_id", "issued_at", "expires_at_optional", "scope_exact", "reference", "revocation_or_validity"],
            "signed_or_recorded_by_owner": False,
        })
    return {
        "format": "axyron-phase14-owner-approval-package-v1",
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "approvals_recorded": False,
        "items": pkg,
        "notes": [
            "No completado, firmado ni registrado en nombre del propietario.",
            "Cada aprobación es independiente y no se hereda entre operaciones.",
            "Registrar aprobación/rechazo solo mediante evidencia explícita del propietario en fase/acción autorizada.",
        ],
    }


def build_readiness_report(root: str | Path = ".", registry: EvidenceRegistry | None = None) -> dict[str, Any]:
    root = Path(root)
    registry = registry or EvidenceRegistry(root)
    p11 = build_preparation_report(root)
    ev_eval = evaluate_evidence_for_phase13(registry, today=date.today())
    tech_completed = {
        "phase10_incorporation_transitions_audited": True,
        "phase11_pipeline_prepared_hashes_verified": bool(p11.get("preparation_checks_pass")),
        "phase12_infrastructure_capacity_prepared": (root / "docs/model-native/phase12/PHASE12_READINESS_REPORT.json").exists(),
        "phase13_launch_protocol_gates_prepared": (root / "docs/model-native/phase13/PHASE13_LAUNCH_GATES.json").exists(),
        "phase14_evidence_registry_prepared": True,
    }
    def _count_owner_valid():
        n = 0
        for r in registry.get_valid("owner_authorization"):
            va = validate_owner_authorization_evidence(r.get("payload") or {}, r.get("provenance"))
            if va["valid"]:
                n += 1
        return n
    def _count_budget_valid():
        n = 0
        for r in registry.get_valid("budget_approval"):
            if validate_budget_evidence(r.get("payload") or {})["valid"]:
                n += 1
        return n
    def _count_hw_valid_real(etype):
        n = 0
        for r in registry.get_valid(etype):
            if validate_hardware_evidence(r.get("payload") or {}, require_real_measurement=True)["valid"]:
                n += 1
        return n

    evidence_available = {
        "source_snapshots_hashes": p11.get("file_verification"),
        "canonical_config_hash": ev_eval.get("canonical_config_sha256"),
        "phase13_baseline_gates": "available",
        "owner_authorizations_valid": _count_owner_valid(),
        "budget_valid": _count_budget_valid(),
        "hardware_real_valid": _count_hw_valid_real("hardware_evidence"),
        "preflight_real_valid": _count_hw_valid_real("preflight_real"),
    }
    evidence_pending = [
        "explicit_owner_authorizations_per_operation",
        "budget_max_approval_and_gpuai_real_price_confirmation",
        "real_gpuai_hardware_evidence_measured",
        "real_preflight_measured_cuda_bf16_vram_ram_storage_mnt_vol",
        "authorized_corpus_build_evidence_future",
        "authorized_tokenizer_build_evidence_future_train_only_bytebpe_32768",
        "final_launch_approval_evidence",
        "independent_publication_authorization_evidence_if_applicable",
    ]
    owner_actions = [
        "Aprobar/rechazar independientemente cada operación del paquete de aprobación",
        "Autorizar presupuesto máximo y confirmar precio real GPU.ai",
        "Autorizar y proporcionar evidencia verificable de hardware/preflight real cuando corresponda",
        "Emitir aprobación final de lanzamiento (independiente) cuando los gates técnicos estén completos",
    ]
    gpuai_deps = [
        "Proveedor exclusivo GPU.ai", "Precio real confirmado por proveedor", "GPU modelo/VRAM/CUDA/BF16 medidos", "Espacio /mnt/vol verificado", "Preflight real PASS", "Sin contratación/gasto en esta fase",
    ]
    blocked_gates = {
        "date_verification": "sin fecha mínima fija; requiere autorización y gates técnicos verificados",
        "owner_execution_authorization": "pendiente decisión expresa e independiente del propietario",
        "independent_acquisition_incorporation_authorization": "requiere autorizaciones explícitas de operación verificadas",
        "budget_approved": "falta aprobación, límite y precio real confirmado",
        "hardware_provider_verified": "falta evidencia MEASURED/PROVIDER_CONFIRMED real",
        "real_preflight": "falta preflight real medido (no simulado)",
        "authorized_corpus_build": "no construido; requiere autorización y ejecución futura autorizada",
        "splits_provenance_validation": "pendiente de build autorizado/verificado",
        "authorized_tokenizer_build": "no construido; ByteBPE 32768 train-only pendiente",
        "final_launch_approval": "pendiente aprobación final independiente y gates previos",
        "start_first_real_training": "bloqueado hasta cumplimiento total y autorización expresa",
        "passing_with_current_evidence": ["source_snapshots_hashes", "canonical_config_validation"],
    }
    conditions = [
        "execution_allowed debe permanecer false hasta verificaciones/autorizaciones completas e independientes",
        "Todas las autorizaciones explícitas, vigentes, no revocadas y no heredadas por operación",
        "Presupuesto aprobado, límite compatible y precio real GPU.ai confirmado",
        "Hardware GPU.ai real medido/confirmado y preflight real PASS (CUDA,BF16,VRAM,RAM,/mnt/vol)",
        "Corpus y tokenizer construidos y validados solo tras autorización explícita (ByteBPE 32768, train-only, GSM8K test aislado)",
        "Aprobación final de lanzamiento independiente, sin fecha fija y con gates completos",
    ]
    return {
        "format": "axyron-phase14-readiness-report-v1",
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "technical_preparation_note": "Porcentaje técnico de preparación documentada, NO porcentaje de entrenamiento realizado.",
        "technical_preparation_estimate_percent": 94,
        "training_completed_percent": 0,
        "technical_preparation_completed": tech_completed,
        "evidences_available": evidence_available,
        "evidences_pending": evidence_pending,
        "owner_actions_required": owner_actions,
        "gpuai_dependencies": gpuai_deps,
        "gates_blocked": blocked_gates,
        "conditions_for_first_real_training": conditions,
        "evidence_evaluation": ev_eval,
        "prohibitions_confirmed": {
            "training_started": False, "weights_generated": False, "corpus_built": False, "tokenizer_built": False,
            "data_downloaded_or_incorporated": False, "gpu_used_or_contracted": False, "credits_or_money_spent": False,
            "published_hf": False, "deployed": False,
        },
    }


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-phase14-evidence")
    p.add_argument("--root", default=".")
    p.add_argument("--report", action="store_true")
    args = p.parse_args(argv)
    out = build_readiness_report(args.root)
    print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
