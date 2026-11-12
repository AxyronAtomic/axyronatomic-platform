#!/usr/bin/env python3
"""Acquire pinned NIST SSDF and MITRE ATT&CK source bytes for review only.

This tool downloads original source artifacts, computes local SHA-256 digests,
and writes a provenance manifest. It does NOT extract corpus records, approve
rights, create an approval ledger, modify the training corpus, or start training.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

USER_AGENT = "AXYRON-ATOMIC-pinned-source-acquisition/1.0"
MITRE_REPO = "https://raw.githubusercontent.com/mitre-attack/attack-stix-data"
MITRE_COMMIT = "f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7"
NIST_PDF = (
    "https://nvlpubs.nist.gov/nistpubs/SpecialPublications/"
    "NIST.SP.800-218.pdf"
)
ARTIFACTS = (
    {
        "name": "nist_sp_800_218_v1_1_pdf",
        "url": NIST_PDF,
        "filename": "NIST.SP.800-218.pdf",
        "source_version": "NIST SP 800-218 SSDF v1.1 final, February 2022",
        "rights_note": "Primary NIST publication text only; preserve attribution; review embedded or referenced third-party content separately.",
    },
    {
        "name": "mitre_attack_v20_1_license",
        "url": f"{MITRE_REPO}/{MITRE_COMMIT}/LICENSE.txt",
        "filename": "MITRE-ATTACK-v20.1-LICENSE.txt",
        "source_version": f"MITRE ATT&CK v20.1 repository commit {MITRE_COMMIT}",
        "rights_note": "Retain exact license and required MITRE designation with any permitted copy.",
    },
    {
        "name": "mitre_attack_v20_1_enterprise",
        "url": f"{MITRE_REPO}/{MITRE_COMMIT}/enterprise-attack/enterprise-attack-20.1.json",
        "filename": "enterprise-attack-20.1.json",
        "source_version": f"MITRE ATT&CK Enterprise v20.1 at commit {MITRE_COMMIT}",
        "rights_note": "Do not ingest external-reference content; object-level human review remains mandatory.",
    },
    {
        "name": "mitre_attack_v20_1_mobile",
        "url": f"{MITRE_REPO}/{MITRE_COMMIT}/mobile-attack/mobile-attack-20.1.json",
        "filename": "mobile-attack-20.1.json",
        "source_version": f"MITRE ATT&CK Mobile v20.1 at commit {MITRE_COMMIT}",
        "rights_note": "Do not ingest external-reference content; object-level human review remains mandatory.",
    },
    {
        "name": "mitre_attack_v20_1_ics",
        "url": f"{MITRE_REPO}/{MITRE_COMMIT}/ics-attack/ics-attack-20.1.json",
        "filename": "ics-attack-20.1.json",
        "source_version": f"MITRE ATT&CK ICS v20.1 at commit {MITRE_COMMIT}",
        "rights_note": "Do not ingest external-reference content; object-level human review remains mandatory.",
    },
)


def download(url: str, destination: Path) -> dict:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT, "Accept": "*/*"},
    )
    digest = hashlib.sha256()
    byte_count = 0
    fd, temporary_name = tempfile.mkstemp(
        prefix=f".{destination.name}.", suffix=".partial", dir=destination.parent
    )
    try:
        with os.fdopen(fd, "wb") as output:
            with urllib.request.urlopen(request, timeout=120) as response:
                status = getattr(response, "status", 200)
                final_url = response.geturl()
                if status != 200:
                    raise RuntimeError(f"unexpected_http_status:{status}:{url}")
                content_type = response.headers.get("Content-Type", "")
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    output.write(chunk)
                    digest.update(chunk)
                    byte_count += len(chunk)
            output.flush()
            os.fsync(output.fileno())
        if byte_count == 0:
            raise RuntimeError(f"empty_download:{url}")
        os.replace(temporary_name, destination)
        return {
            "requested_url": url,
            "final_url": final_url,
            "http_status": status,
            "content_type": content_type,
            "filename": destination.name,
            "bytes": byte_count,
            "sha256": digest.hexdigest(),
        }
    except Exception:
        try:
            os.unlink(temporary_name)
        except FileNotFoundError:
            pass
        raise


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="New review-only directory; never point this at the approved corpus",
    )
    args = parser.parse_args()
    output = args.output.expanduser().resolve()
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")
    output.mkdir(parents=True, exist_ok=True)

    acquired = []
    failures = []
    for artifact in ARTIFACTS:
        target = output / artifact["filename"]
        try:
            record = download(artifact["url"], target)
            acquired.append({**artifact, **record, "status": "DOWNLOADED_REVIEW_ONLY"})
        except Exception as exc:
            failures.append({
                "name": artifact["name"],
                "url": artifact["url"],
                "error": f"{type(exc).__name__}:{exc}",
                "status": "DOWNLOAD_FAILED",
            })

    manifest = {
        "format": "axyron-pinned-source-acquisition-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "REVIEW_ONLY_SOURCE_SNAPSHOT",
        "training_authorized": False,
        "human_approval_created": False,
        "corpus_modified": False,
        "mitre_repository": "mitre-attack/attack-stix-data",
        "mitre_commit": MITRE_COMMIT,
        "mitre_commit_signature": "UNSIGNED_NOT_VERIFIED",
        "artifacts": acquired,
        "failures": failures,
        "next_required_steps": [
            "Independently inspect exact license and notices.",
            "Validate downloaded file formats and source version metadata.",
            "Inventory records with stable source locators and content hashes.",
            "Exclude external third-party content unless separately rights-cleared.",
            "Obtain real human approval and evidence for every individual record.",
            "Keep evaluation data separate from all training data.",
        ],
        "decision": (
            "REVIEW_SNAPSHOT_INCOMPLETE"
            if failures
            else "REVIEW_SNAPSHOT_DOWNLOADED_NOT_APPROVED"
        ),
    }
    manifest_path = output / "source_snapshot_manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    print(f"MANIFEST: {manifest_path}")
    return 0 if not failures else 2


if __name__ == "__main__":
    raise SystemExit(main())
