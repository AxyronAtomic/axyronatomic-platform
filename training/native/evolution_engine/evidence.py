"""Authenticated, provenance-bound evidence envelopes for AXYRON ATOMIC.

HMAC-SHA256 authenticates evidence between trusted services sharing a protected
key. It is not a digital signature and does not provide non-repudiation. Keys
must be provisioned outside the repository and access-controlled by operators.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import hmac
import json
import math
import re
from types import MappingProxyType
from typing import Mapping

from .identity import MODEL_ID, MODEL_NAME

_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_GIT_SHA = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")


class EvidenceVerificationError(ValueError):
    """Raised when an evidence envelope is invalid or cannot be trusted."""


def _canonical(payload: object) -> bytes:
    try:
        return json.dumps(
            payload, sort_keys=True, separators=(",", ":"),
            ensure_ascii=False, allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise EvidenceVerificationError("evidence_payload_must_be_finite_json") from exc


def _digest(value: object, field: str) -> None:
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise EvidenceVerificationError(f"{field}_must_be_lowercase_sha256")


def _identity(value: object, field: str) -> None:
    if not isinstance(value, str) or not value.strip() or len(value) > 256:
        raise EvidenceVerificationError(f"{field}_required")


@dataclass(frozen=True)
class EvidenceClaims:
    """All provenance fields that a trusted evidence signer must bind."""

    experiment_id: str
    checkpoint_sha256: str
    source_commit: str
    corpus_sha256: str
    tokenizer_sha256: str
    evaluation_suite_id: str
    evaluation_policy_id: str
    run_id: str
    sample_count: int
    metrics: Mapping[str, float]
    created_at: str
    model_id: str = MODEL_ID
    model_name: str = MODEL_NAME

    def __post_init__(self) -> None:
        if self.model_id != MODEL_ID or self.model_name != MODEL_NAME:
            raise EvidenceVerificationError("evidence_model_identity_mismatch")
        for name in ("experiment_id", "checkpoint_sha256", "corpus_sha256", "tokenizer_sha256"):
            _digest(getattr(self, name), name)
        if not isinstance(self.source_commit, str) or not _GIT_SHA.fullmatch(self.source_commit):
            raise EvidenceVerificationError("source_commit_must_be_full_git_sha")
        for name in ("evaluation_suite_id", "evaluation_policy_id", "run_id"):
            _identity(getattr(self, name), name)
        if not isinstance(self.sample_count, int) or isinstance(self.sample_count, bool) or self.sample_count <= 0:
            raise EvidenceVerificationError("sample_count_must_be_positive_integer")
        if not isinstance(self.metrics, Mapping) or not self.metrics:
            raise EvidenceVerificationError("evidence_metrics_required")
        normalized = dict(self.metrics)
        for name, value in normalized.items():
            if not isinstance(name, str) or not name.strip():
                raise EvidenceVerificationError("metric_name_required")
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise EvidenceVerificationError(f"metric_{name}_must_be_finite")
        object.__setattr__(self, "metrics", MappingProxyType(normalized))
        if not isinstance(self.created_at, str):
            raise EvidenceVerificationError("created_at_must_be_utc_iso8601")
        try:
            parsed = datetime.fromisoformat(self.created_at.replace("Z", "+00:00"))
        except ValueError as exc:
            raise EvidenceVerificationError("created_at_must_be_utc_iso8601") from exc
        if parsed.tzinfo is None or parsed.utcoffset() != timezone.utc.utcoffset(parsed):
            raise EvidenceVerificationError("created_at_must_be_utc_iso8601")

    def payload(self) -> dict:
        return {
            "model_id": self.model_id,
            "model_name": self.model_name,
            "experiment_id": self.experiment_id,
            "checkpoint_sha256": self.checkpoint_sha256,
            "source_commit": self.source_commit,
            "corpus_sha256": self.corpus_sha256,
            "tokenizer_sha256": self.tokenizer_sha256,
            "evaluation_suite_id": self.evaluation_suite_id,
            "evaluation_policy_id": self.evaluation_policy_id,
            "run_id": self.run_id,
            "sample_count": self.sample_count,
            "metrics": dict(sorted(self.metrics.items())),
            "created_at": self.created_at,
        }

    @property
    def claims_sha256(self) -> str:
        return hashlib.sha256(_canonical(self.payload())).hexdigest()


@dataclass(frozen=True)
class SignedEvidence:
    key_id: str
    signer_id: str
    claims: EvidenceClaims
    signature_hmac_sha256: str

    def to_dict(self) -> dict:
        return {
            "format": "axyron-signed-evidence-v1",
            "algorithm": "HMAC-SHA256",
            "key_id": self.key_id,
            "signer_id": self.signer_id,
            "claims": self.claims.payload(),
            "signature_hmac_sha256": self.signature_hmac_sha256,
        }


@dataclass(frozen=True)
class VerifiedEvidence:
    claims: EvidenceClaims
    key_id: str
    signer_id: str
    claims_sha256: str


def _signature_payload(claims: EvidenceClaims, key_id: str, signer_id: str) -> dict:
    return {
        "format": "axyron-signed-evidence-v1",
        "algorithm": "HMAC-SHA256",
        "key_id": key_id,
        "signer_id": signer_id,
        "claims": claims.payload(),
    }


def sign_evidence(
    claims: EvidenceClaims,
    *,
    key_id: str,
    signer_id: str,
    secret_key: bytes,
) -> SignedEvidence:
    """Create an authenticated envelope; never persist or return the key."""
    _identity(key_id, "key_id")
    _identity(signer_id, "signer_id")
    if not isinstance(secret_key, bytes) or len(secret_key) < 32:
        raise EvidenceVerificationError("evidence_hmac_key_must_be_at_least_32_bytes")
    signed_payload = _signature_payload(claims, key_id, signer_id)
    signature = hmac.new(secret_key, _canonical(signed_payload), hashlib.sha256).hexdigest()
    return SignedEvidence(key_id, signer_id, claims, signature)


def verify_evidence(
    envelope: SignedEvidence | Mapping[str, object],
    *,
    trusted_keys: Mapping[str, bytes],
    expected: Mapping[str, object] | None = None,
) -> VerifiedEvidence:
    """Verify HMAC, signer trust and caller-supplied provenance expectations.

    The expected mapping should bind the envelope to the active experiment,
    checkpoint, source revision, corpus, tokenizer and evaluation policy.
    Trusted keys must come from protected operator configuration, never from
    the untrusted evidence envelope.
    """
    if isinstance(envelope, SignedEvidence):
        data = envelope.to_dict()
    elif isinstance(envelope, Mapping):
        data = dict(envelope)
    else:
        raise EvidenceVerificationError("invalid_evidence_envelope")
    if data.get("format") != "axyron-signed-evidence-v1" or data.get("algorithm") != "HMAC-SHA256":
        raise EvidenceVerificationError("unsupported_evidence_format_or_algorithm")
    key_id, signer_id = data.get("key_id"), data.get("signer_id")
    _identity(key_id, "key_id")
    _identity(signer_id, "signer_id")
    if not isinstance(trusted_keys, Mapping) or key_id not in trusted_keys:
        raise EvidenceVerificationError("untrusted_evidence_key")
    key = trusted_keys[key_id]
    if not isinstance(key, bytes) or len(key) < 32:
        raise EvidenceVerificationError("invalid_trusted_evidence_key")
    raw_claims = data.get("claims")
    if not isinstance(raw_claims, Mapping):
        raise EvidenceVerificationError("evidence_claims_required")
    claims = EvidenceClaims(**dict(raw_claims))
    signature = data.get("signature_hmac_sha256")
    if not isinstance(signature, str) or not _SHA256.fullmatch(signature):
        raise EvidenceVerificationError("invalid_evidence_signature_encoding")
    signed_payload = _signature_payload(claims, key_id, signer_id)
    expected_signature = hmac.new(key, _canonical(signed_payload), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected_signature):
        raise EvidenceVerificationError("evidence_signature_invalid")
    if expected is not None:
        if not isinstance(expected, Mapping):
            raise EvidenceVerificationError("expected_provenance_must_be_mapping")
        actual = claims.payload()
        for field, value in expected.items():
            if field not in actual or actual[field] != value:
                raise EvidenceVerificationError(f"evidence_provenance_mismatch:{field}")
    return VerifiedEvidence(claims, key_id, signer_id, claims.claims_sha256)
