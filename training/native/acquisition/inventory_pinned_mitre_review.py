#!/usr/bin/env python3
"""Build a review-only inventory from pinned MITRE ATT&CK STIX snapshots.

The output is metadata for human review, not an approved corpus. It never
follows external references, creates approval entries, modifies source files,
or authorizes training.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

EXPECTED = {
    "enterprise-attack-20.1.json": "mitre_attack_v20_1_enterprise",
    "mobile-attack-20.1.json": "mitre_attack_v20_1_mobile",
    "ics-attack-20.1.json": "mitre_attack_v20_1_ics",
}
FORMAT = "axyron-mitre-attack-review-inventory-v1"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def canonical_object_hash(obj: dict) -> str:
    encoded = json.dumps(
        obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return sha256_bytes(encoded)


def write_jsonl(path: Path, records: list[dict]) -> str:
    digest = hashlib.sha256()
    with path.open("wb") as stream:
        for record in records:
            line = (
                json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n"
            ).encode("utf-8")
            stream.write(line)
            digest.update(line)
    return digest.hexdigest()


def load_verified_snapshot(root: Path) -> tuple[dict, dict[str, Path]]:
    manifest_path = root / "source_snapshot_manifest.json"
    if not manifest_path.is_file():
        raise ValueError(f"source_snapshot_manifest_missing:{manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != "axyron-pinned-source-acquisition-v1":
        raise ValueError("unsupported_source_snapshot_manifest")
    if manifest.get("decision") != "REVIEW_SNAPSHOT_DOWNLOADED_NOT_APPROVED":
        raise ValueError("source_snapshot_not_complete_review_download")
    if manifest.get("training_authorized") is not False:
        raise ValueError("unexpected_training_authorization_state")

    by_name = {item.get("name"): item for item in manifest.get("artifacts", [])}
    paths = {}
    for filename, artifact_name in EXPECTED.items():
        item = by_name.get(artifact_name)
        if not isinstance(item, dict) or item.get("status") != "DOWNLOADED_REVIEW_ONLY":
            raise ValueError(f"required_artifact_not_downloaded:{artifact_name}")
        path = root / filename
        if not path.is_file():
            raise ValueError(f"snapshot_file_missing:{filename}")
        data = path.read_bytes()
        if len(data) != item.get("bytes") or sha256_bytes(data) != item.get("sha256"):
            raise ValueError(f"snapshot_integrity_mismatch:{filename}")
        paths[filename] = path
    return manifest, paths


def inventory_file(path: Path, domain: str) -> tuple[list[dict], Counter]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or payload.get("type") != "bundle":
        raise ValueError(f"invalid_stix_bundle:{path.name}")
    objects = payload.get("objects")
    if not isinstance(objects, list):
        raise ValueError(f"stix_bundle_objects_not_list:{path.name}")

    records = []
    types: Counter = Counter()
    for index, obj in enumerate(objects):
        if not isinstance(obj, dict):
            raise ValueError(f"stix_object_not_dict:{path.name}:index={index}")
        stix_id = obj.get("id")
        stix_type = obj.get("type")
        if not isinstance(stix_id, str) or not isinstance(stix_type, str):
            raise ValueError(f"stix_object_missing_id_or_type:{path.name}:index={index}")
        refs = obj.get("external_references", [])
        if not isinstance(refs, list):
            raise ValueError(f"external_references_not_list:{path.name}:index={index}")
        ref_sources = sorted({
            ref.get("source_name")
            for ref in refs
            if isinstance(ref, dict) and isinstance(ref.get("source_name"), str)
        })
        attack_ids = sorted({
            ref.get("external_id")
            for ref in refs
            if isinstance(ref, dict)
            and ref.get("source_name") == "mitre-attack"
            and isinstance(ref.get("external_id"), str)
        })
        description = obj.get("description")
        if not isinstance(description, str):
            description = ""
        record = {
            "inventory_format": FORMAT,
            "source_dataset": path.name,
            "source_domain": domain,
            "source_object_index": index,
            "source_stix_id": stix_id,
            "source_stix_type": stix_type,
            "source_object_sha256": canonical_object_hash(obj),
            "name": obj.get("name") if isinstance(obj.get("name"), str) else "",
            "description": description,
            "created": obj.get("created"),
            "modified": obj.get("modified"),
            "revoked": bool(obj.get("revoked", False)),
            "attack_external_ids": attack_ids,
            "external_reference_count": len(refs),
            "external_reference_source_names": ref_sources,
            "object_marking_refs": obj.get("object_marking_refs", []),
            "x_mitre_domains": obj.get("x_mitre_domains", []),
            "review_status": "HUMAN_REVIEW_REQUIRED_NOT_APPROVED",
            "training_eligible": False,
            "external_reference_content_fetched": False,
        }
        records.append(record)
        types[stix_type] += 1
    return records, types


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot-dir", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()

    snapshot = args.snapshot_dir.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if output == snapshot or snapshot in output.parents:
        raise SystemExit("output_must_not_be_inside_source_snapshot")
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")

    acquisition_manifest, source_paths = load_verified_snapshot(snapshot)
    output.mkdir(parents=True, exist_ok=True)

    all_records = []
    aggregate_types: Counter = Counter()
    source_counts = {}
    duplicate_ids = []
    seen_ids = set()
    for filename, path in source_paths.items():
        domain = filename.removesuffix("-20.1.json").replace("-attack", "")
        records, types = inventory_file(path, domain)
        source_counts[filename] = len(records)
        aggregate_types.update(types)
        for record in records:
            identity = (record["source_dataset"], record["source_stix_id"])
            if identity in seen_ids:
                duplicate_ids.append(identity)
            seen_ids.add(identity)
            all_records.append(record)

    inventory_path = output / "mitre_attack_object_inventory.jsonl"
    inventory_sha256 = write_jsonl(inventory_path, all_records)
    report = {
        "format": FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "HUMAN_REVIEW_INVENTORY_ONLY",
        "source_snapshot_manifest_sha256": sha256_bytes(
            (snapshot / "source_snapshot_manifest.json").read_bytes()
        ),
        "mitre_commit": acquisition_manifest.get("mitre_commit"),
        "source_files": source_counts,
        "total_objects": len(all_records),
        "object_type_counts": dict(sorted(aggregate_types.items())),
        "duplicate_ids_within_same_source": len(duplicate_ids),
        "inventory_file": inventory_path.name,
        "inventory_file_sha256": inventory_sha256,
        "training_authorized": False,
        "human_approval_created": False,
        "corpus_modified": False,
        "external_references_followed": False,
        "all_records_require_individual_rights_and_quality_review": True,
        "decision": "INVENTORY_CREATED_NOT_APPROVED",
        "limitations": [
            "The inventory does not establish legal sufficiency or reviewer identity.",
            "Object hashes identify canonical parsed JSON objects, not the source file bytes.",
            "External reference URLs and their content are intentionally not copied or fetched.",
            "MITRE markings and the exact source license/notice must be reviewed before any later use.",
            "No record is eligible for training until independently approved and linked to real evidence.",
        ],
    }
    report_path = output / "mitre_attack_inventory_manifest.json"
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"INVENTORY: {inventory_path}")
    print(f"MANIFEST: {report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
