"""Source adapters for authorized corpus preparation.

Adapters convert authorized staged snapshots/candidates into normalized records
with provenance, license, version and capture metadata. No network access.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Iterable, Iterator


@dataclass(frozen=True)
class SourceSpec:
    source_id: str
    domain: str
    license: str
    source_name: str
    authorization: str
    version: str
    captured_at: str
    provenance_base: str
    input_path: str
    adapter: str
    destination: str = "training_pool"  # training_pool|train_validation_pool|evaluation_isolated|excluded
    allow_in_training: bool = True
    allow_in_validation: bool = True
    allow_in_test: bool = True
    allow_in_tokenizer: bool = True
    allow_in_vocab_selection: bool = True
    allow_in_hyperparameter_tuning: bool = True
    notes: tuple[str, ...] = field(default_factory=tuple)
    snapshot_sha256: str | None = None


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _base_record(spec: SourceSpec, *, record_id: str, text: str, provenance: str,
                 group_id: str | None = None, extra: dict | None = None) -> dict:
    row = {
        "id": record_id,
        "text": text,
        "source": spec.source_name,
        "source_id": spec.source_id,
        "license": spec.license,
        "provenance": provenance,
        "authorization": spec.authorization,
        "domain": spec.domain,
        "group_id": group_id or record_id,
        "source_version": spec.version,
        "snapshot_sha256": spec.snapshot_sha256,
        "capture_date": spec.captured_at,
        "review_status": "AUTHORIZED_PREPARED",
    }
    if extra:
        protected = set(row)
        collisions = sorted(protected.intersection(extra))
        if collisions:
            raise ValueError("source_adapter_metadata_override_forbidden:" + ",".join(collisions))
        row.update(extra)
    return row


def iter_jsonl_records(path: str | Path) -> Iterator[dict]:
    with Path(path).open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid_jsonl_line:{line_number}") from exc
            if not isinstance(row, dict):
                raise ValueError(f"jsonl_line_must_be_object:{line_number}")
            row["_line_number"] = line_number
            yield row


def adapt_prepared_jsonl(spec: SourceSpec) -> Iterator[dict]:
    """Pass-through adapter for already-prepared candidate JSONL with metadata enrichment."""
    protected_input_fields = {
        "source", "source_id", "license", "provenance", "authorization",
        "domain", "source_version", "snapshot_sha256", "capture_date",
        "review_status",
    }
    for row in iter_jsonl_records(spec.input_path):
        # Authority and provenance are supplied exclusively by the approved
        # SourceSpec/registry. Never silently ignore or accept document-level
        # attempts to replace those values.
        collisions = sorted(protected_input_fields.intersection(row))
        if collisions:
            raise ValueError(
                "source_adapter_metadata_override_forbidden:" + ",".join(collisions)
            )
        text = row.get("text")
        prompt = row.get("prompt")
        completion = row.get("completion")
        if not isinstance(text, str) and isinstance(prompt, str) and isinstance(completion, str):
            text = f"Problem: {prompt}\nSolution: {completion}"
        if not isinstance(text, str):
            raise ValueError(f"source_record_missing_text:{spec.source_id}:{row.get('_line_number')}")
        record_id = str(row.get("id") or f"{spec.source_id}-{row['_line_number']}")
        provenance = str(row.get("provenance") or f"{spec.provenance_base}#line={row['_line_number']}")
        extra = {}
        for key in ("prompt", "completion", "review_status"):
            if key in row:
                extra[key] = row[key]
        yield _base_record(
            spec,
            record_id=record_id,
            text=text,
            provenance=provenance,
            group_id=str(row.get("group_id") or record_id),
            extra=extra,
        )


def adapt_cisa_kev_raw(spec: SourceSpec) -> Iterator[dict]:
    """Adapt CISA KEV raw snapshot JSON into defensive metadata records."""
    payload = json.loads(Path(spec.input_path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("cisa_kev_snapshot_must_be_object")
    vulnerabilities = payload.get("vulnerabilities")
    if not isinstance(vulnerabilities, list):
        raise ValueError("cisa_kev_vulnerabilities_must_be_list")
    catalog = payload.get("catalogVersion")
    released = payload.get("dateReleased")
    for index, item in enumerate(vulnerabilities):
        if not isinstance(item, dict):
            raise ValueError(f"cisa_kev_item_must_be_object:{index}")
        cve = str(item.get("cveID") or f"unknown-{index}")
        vendor = str(item.get("vendorProject") or "")
        product = str(item.get("product") or "")
        vuln_name = str(item.get("vulnerabilityName") or "")
        description = str(item.get("shortDescription") or "")
        action = str(item.get("requiredAction") or "")
        due = str(item.get("dueDate") or "")
        ransomware = str(item.get("knownRansomwareCampaignUse") or "")
        notes = str(item.get("notes") or "")
        text = (
            f"CVE: {cve}\nVendor: {vendor}\nProduct: {product}\n"
            f"Vulnerability: {vuln_name}\nDescription: {description}\n"
            f"Required action: {action}\nDue date: {due}\n"
            f"Known ransomware campaign use: {ransomware}\nNotes: {notes}"
        ).strip()
        provenance = (
            f"{spec.provenance_base}#catalogVersion={catalog};dateReleased={released};cveID={cve};index={index}"
        )
        yield _base_record(
            spec,
            record_id=f"cisa-kev-{cve}",
            text=text,
            provenance=provenance,
            group_id=f"cisa-kev-{cve}",
            extra={"cve_id": cve, "catalog_version": catalog, "date_released": released},
        )


ADAPTERS = {
    "prepared_jsonl": adapt_prepared_jsonl,
    "cisa_kev_raw": adapt_cisa_kev_raw,
}


def adapt_source(spec: SourceSpec) -> Iterator[dict]:
    adapter = ADAPTERS.get(spec.adapter)
    if adapter is None:
        raise ValueError(f"unknown_source_adapter:{spec.adapter}")
    input_path = Path(spec.input_path)
    if not input_path.is_file():
        raise ValueError(f"source_input_snapshot_missing:{spec.source_id}")
    actual_snapshot_sha256 = source_snapshot_hash(spec)
    if spec.snapshot_sha256 is not None:
        expected = str(spec.snapshot_sha256).lower()
        if len(expected) != 64 or any(ch not in "0123456789abcdef" for ch in expected):
            raise ValueError(f"source_snapshot_sha256_invalid:{spec.source_id}")
        if actual_snapshot_sha256 != expected:
            raise ValueError(f"source_snapshot_hash_mismatch:{spec.source_id}")
    else:
        # Compatibility for isolated fixtures. Production registry validation
        # must bind this computed digest to an explicitly approved snapshot.
        spec = replace(spec, snapshot_sha256=actual_snapshot_sha256)
    yield from adapter(spec)


def source_snapshot_hash(spec: SourceSpec) -> str:
    return _sha256_file(Path(spec.input_path))
