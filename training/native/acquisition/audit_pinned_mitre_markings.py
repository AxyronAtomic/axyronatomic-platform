#!/usr/bin/env python3
"""Audit STIX object and granular markings in pinned MITRE snapshots.

This is a read-only rights/handling review aid. It does not approve content,
change the corpus, or authorize training.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

EXPECTED = {
    "enterprise-attack-20.1.json": "mitre_attack_v20_1_enterprise",
    "mobile-attack-20.1.json": "mitre_attack_v20_1_mobile",
    "ics-attack-20.1.json": "mitre_attack_v20_1_ics",
}
FORMAT = "axyron-mitre-marking-audit-v1"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def load_snapshots(root: Path) -> tuple[dict, dict[str, list[dict]]]:
    manifest_path = root / "source_snapshot_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != "axyron-pinned-source-acquisition-v1":
        raise ValueError("unsupported_snapshot_manifest")
    if manifest.get("decision") != "REVIEW_SNAPSHOT_DOWNLOADED_NOT_APPROVED":
        raise ValueError("snapshot_not_review_only_complete")
    if manifest.get("training_authorized") is not False:
        raise ValueError("unexpected_training_authorization")
    artifacts = {x.get("name"): x for x in manifest.get("artifacts", [])}
    bundles = {}
    for filename, artifact_name in EXPECTED.items():
        artifact = artifacts.get(artifact_name)
        path = root / filename
        if not isinstance(artifact, dict) or artifact.get("status") != "DOWNLOADED_REVIEW_ONLY":
            raise ValueError(f"artifact_not_downloaded:{artifact_name}")
        raw = path.read_bytes()
        if len(raw) != artifact.get("bytes") or sha256(raw) != artifact.get("sha256"):
            raise ValueError(f"snapshot_integrity_mismatch:{filename}")
        payload = json.loads(raw)
        if payload.get("type") != "bundle" or not isinstance(payload.get("objects"), list):
            raise ValueError(f"invalid_stix_bundle:{filename}")
        bundles[filename] = payload["objects"]
    return manifest, bundles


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

    acquisition, bundles = load_snapshots(root)
    definitions: dict[str, dict] = {}
    uses: dict[str, list[dict]] = defaultdict(list)
    granular_counts = Counter()
    malformed = []
    object_counts = Counter()

    for filename, objects in bundles.items():
        for index, obj in enumerate(objects):
            if not isinstance(obj, dict):
                malformed.append({"file": filename, "index": index, "reason": "object_not_dict"})
                continue
            stix_id = obj.get("id")
            stix_type = obj.get("type")
            object_counts[stix_type or "MISSING"] += 1
            if stix_type == "marking-definition" and isinstance(stix_id, str):
                definitions[stix_id] = {
                    "id": stix_id,
                    "name": obj.get("name"),
                    "definition_type": obj.get("definition_type"),
                    "definition": obj.get("definition"),
                    "created": obj.get("created"),
                    "source_file": filename,
                    "source_object_sha256": sha256(json.dumps(
                        obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")
                    ).encode("utf-8")),
                }
            refs = obj.get("object_marking_refs", [])
            if refs is not None and not isinstance(refs, list):
                malformed.append({"file": filename, "id": stix_id, "reason": "object_marking_refs_not_list"})
                refs = []
            for ref in refs:
                uses[str(ref)].append({
                    "file": filename, "object_id": stix_id, "object_type": stix_type,
                    "scope": "object_marking_refs",
                })
            granular = obj.get("granular_markings", [])
            if granular is not None and not isinstance(granular, list):
                malformed.append({"file": filename, "id": stix_id, "reason": "granular_markings_not_list"})
                granular = []
            for gm_index, gm in enumerate(granular):
                granular_counts["instances"] += 1
                if not isinstance(gm, dict):
                    malformed.append({"file": filename, "id": stix_id, "reason": "granular_marking_not_dict"})
                    continue
                ref = gm.get("marking_ref")
                if ref is not None:
                    uses[str(ref)].append({
                        "file": filename, "object_id": stix_id, "object_type": stix_type,
                        "scope": "granular_markings", "granular_index": gm_index,
                        "selectors": gm.get("selectors", []),
                    })
                elif "lang" in gm:
                    granular_counts["language_only_instances"] += 1
                else:
                    malformed.append({"file": filename, "id": stix_id, "reason": "granular_marking_missing_marking_ref_or_lang"})

    marking_rows = []
    unknown_refs = []
    for ref, references in sorted(uses.items()):
        definition = definitions.get(ref)
        row = {
            "marking_ref": ref,
            "definition_found": definition is not None,
            "definition": definition,
            "reference_count": len(references),
            "references": references,
            "human_interpretation_required": True,
            "training_eligible": False,
        }
        marking_rows.append(row)
        if definition is None:
            unknown_refs.append(ref)

    output.mkdir(parents=True, exist_ok=True)
    audit_path = output / "mitre_marking_reference_audit.json"
    audit = {
        "format": FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "MARKING_RESOLUTION_AND_HANDLING_REVIEW_ONLY",
        "mitre_commit": acquisition.get("mitre_commit"),
        "source_snapshot_manifest_sha256": sha256((root / "source_snapshot_manifest.json").read_bytes()),
        "source_object_counts": dict(sorted(object_counts.items())),
        "marking_definition_count": len(definitions),
        "marking_definitions": [definitions[k] for k in sorted(definitions)],
        "marking_reference_count": len(uses),
        "marking_reference_rows": marking_rows,
        "unknown_marking_refs": unknown_refs,
        "granular_marking_counts": dict(sorted(granular_counts.items())),
        "malformed_marking_records": malformed,
        "all_marking_references_resolved": not unknown_refs and not malformed,
        "training_authorized": False,
        "human_approval_created": False,
        "corpus_modified": False,
        "decision": "MARKINGS_INVENTORIED_NOT_APPROVED",
        "limitations": [
            "A resolved marking is not a legal conclusion or approval to train.",
            "Statement markings and MITRE copyright notices require exact interpretation and preservation.",
            "TLP or other handling markings must be honored; unresolved or restrictive markings must remain excluded.",
            "Granular markings apply to selected fields and must not be discarded during any later transformation.",
            "External references and third-party content are not licensed by this audit.",
        ],
    }
    audit_path.write_text(json.dumps(audit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "format": FORMAT,
        "source_object_counts": audit["source_object_counts"],
        "marking_definition_count": len(definitions),
        "marking_reference_count": len(uses),
        "unknown_marking_refs": unknown_refs,
        "granular_marking_counts": audit["granular_marking_counts"],
        "malformed_marking_records": len(malformed),
        "all_marking_references_resolved": audit["all_marking_references_resolved"],
        "training_authorized": False,
        "decision": audit["decision"],
        "audit_file": str(audit_path),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
