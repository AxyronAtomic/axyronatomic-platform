#!/usr/bin/env python3
"""Extract per-object external-reference metadata for human rights review.

URLs are recorded but never fetched. This tool neither approves content nor
adds any source material to the training corpus.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

EXPECTED = {
    "enterprise-attack-20.1.json": "mitre_attack_v20_1_enterprise",
    "mobile-attack-20.1.json": "mitre_attack_v20_1_mobile",
    "ics-attack-20.1.json": "mitre_attack_v20_1_ics",
}
FORMAT = "axyron-mitre-external-reference-review-v1"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot-dir", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()
    root = args.snapshot_dir.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if output == root or root in output.parents:
        raise SystemExit("output_must_not_be_inside_source_snapshot")
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")

    manifest_path = root / "source_snapshot_manifest.json"
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    if manifest.get("format") != "axyron-pinned-source-acquisition-v1":
        raise ValueError("unsupported_snapshot_manifest")
    if manifest.get("decision") != "REVIEW_SNAPSHOT_DOWNLOADED_NOT_APPROVED":
        raise ValueError("snapshot_not_review_only_complete")
    if manifest.get("training_authorized") is not False:
        raise ValueError("unexpected_training_authorization")
    artifacts = {x.get("name"): x for x in manifest.get("artifacts", [])}

    rows = []
    source_object_counts = Counter()
    reference_source_counts = Counter()
    reference_domain_counts = Counter()
    malformed = []
    for filename, artifact_name in EXPECTED.items():
        artifact = artifacts.get(artifact_name)
        path = root / filename
        if not isinstance(artifact, dict) or artifact.get("status") != "DOWNLOADED_REVIEW_ONLY":
            raise ValueError(f"artifact_not_downloaded:{artifact_name}")
        raw = path.read_bytes()
        if len(raw) != artifact.get("bytes") or sha256(raw) != artifact.get("sha256"):
            raise ValueError(f"snapshot_integrity_mismatch:{filename}")
        bundle = json.loads(raw)
        if bundle.get("type") != "bundle" or not isinstance(bundle.get("objects"), list):
            raise ValueError(f"invalid_stix_bundle:{filename}")
        domain = filename.removesuffix("-20.1.json").replace("-attack", "")
        for index, obj in enumerate(bundle["objects"]):
            if not isinstance(obj, dict):
                malformed.append({"file": filename, "index": index, "reason": "object_not_dict"})
                continue
            source_object_counts[domain] += 1
            refs = obj.get("external_references", [])
            if not isinstance(refs, list):
                malformed.append({"file": filename, "object_id": obj.get("id"), "reason": "external_references_not_list"})
                continue
            for ref_index, ref in enumerate(refs):
                if not isinstance(ref, dict):
                    malformed.append({"file": filename, "object_id": obj.get("id"), "reference_index": ref_index, "reason": "reference_not_dict"})
                    continue
                url = ref.get("url") if isinstance(ref.get("url"), str) else None
                parsed = urlparse(url) if url else None
                host = (parsed.hostname or "").lower() if parsed else None
                source_name = ref.get("source_name") if isinstance(ref.get("source_name"), str) else "MISSING"
                if source_name == "mitre-attack" or (host and (host == "attack.mitre.org" or host.endswith(".attack.mitre.org"))):
                    classification = "MITRE_OWN_REFERENCE_REVIEW_EXACT_TARGET"
                elif url:
                    classification = "THIRD_PARTY_URL_SEPARATE_RIGHTS_REVIEW"
                else:
                    classification = "NO_URL_REFERENCE_METADATA_REVIEW"
                reference_source_counts[source_name] += 1
                reference_domain_counts[host or "NO_HOST"] += 1
                rows.append({
                    "format": FORMAT,
                    "source_dataset": filename,
                    "source_domain": domain,
                    "source_object_index": index,
                    "source_stix_id": obj.get("id"),
                    "source_stix_type": obj.get("type"),
                    "source_object_name": obj.get("name"),
                    "source_object_sha256": sha256(json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")),
                    "reference_index": ref_index,
                    "reference_source_name": source_name,
                    "reference_external_id": ref.get("external_id"),
                    "reference_description": ref.get("description"),
                    "reference_url": url,
                    "reference_host": host,
                    "reference_hash": ref.get("hash"),
                    "reference_classification": classification,
                    "reference_content_fetched": False,
                    "human_rights_review_required": True,
                    "training_eligible": False,
                })

    rows.sort(key=lambda x: (
        x["reference_classification"], x["reference_source_name"],
        x["reference_host"] or "", x["source_dataset"],
        x["source_stix_id"] or "", x["reference_index"],
    ))
    output.mkdir(parents=True, exist_ok=True)
    queue_path = output / "mitre_external_reference_review.jsonl"
    digest = hashlib.sha256()
    with queue_path.open("wb") as stream:
        for row in rows:
            line = (json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
            stream.write(line)
            digest.update(line)
    report = {
        "format": FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "PER_REFERENCE_HUMAN_RIGHTS_REVIEW_ONLY",
        "mitre_commit": manifest.get("mitre_commit"),
        "source_snapshot_manifest_sha256": sha256(manifest_bytes),
        "source_object_counts": dict(sorted(source_object_counts.items())),
        "external_reference_records": len(rows),
        "reference_classification_counts": dict(sorted(Counter(x["reference_classification"] for x in rows).items())),
        "reference_source_name_counts": dict(sorted(reference_source_counts.items())),
        "reference_host_counts": dict(sorted(reference_domain_counts.items())),
        "malformed_records": malformed,
        "queue_file": queue_path.name,
        "queue_sha256": digest.hexdigest(),
        "reference_content_fetched": False,
        "training_authorized": False,
        "human_approval_created": False,
        "corpus_modified": False,
        "decision": "EXTERNAL_REFERENCES_INVENTORIED_NOT_APPROVED",
        "controls": [
            "Review each referenced target and its own license before considering any linked material.",
            "MITRE licensing of the STIX object does not establish rights to third-party material at the URL.",
            "Do not fetch or ingest linked content automatically.",
            "Keep all records excluded from training until a real human decision and evidence satisfy the independent approval ledger and corpus gates.",
        ],
    }
    report_path = output / "mitre_external_reference_review_manifest.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"QUEUE: {queue_path}")
    print(f"MANIFEST: {report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
