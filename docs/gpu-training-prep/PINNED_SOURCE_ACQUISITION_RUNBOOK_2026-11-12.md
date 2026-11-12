# Pinned source acquisition runbook — 2026-11-12

## Purpose

Acquire original NIST SSDF v1.1 and MITRE ATT&CK v20.1 source artifacts into a review-only VPS directory. The script calculates SHA-256 over the bytes actually received. It does not extract or approve training records.

## Script

`training/native/acquisition/acquire_pinned_nist_mitre.py`

## Run on the VPS

From the repository root, with the existing `(axyron-native)` environment:

```bash
python training/native/acquisition/acquire_pinned_nist_mitre.py \
  --output data/domain/staging/pinned_sources_2026-11-12
```

The output directory must be new or empty. The script refuses a nonempty directory to avoid silently mixing snapshots.

## Expected files

- `NIST.SP.800-218.pdf`
- `MITRE-ATTACK-v20.1-LICENSE.txt`
- `enterprise-attack-20.1.json`
- `mobile-attack-20.1.json`
- `ics-attack-20.1.json`
- `source_snapshot_manifest.json`

The manifest records requested and final URLs, HTTP status, content type, byte length, UTC acquisition time, and locally calculated SHA-256 for each successfully downloaded artifact. Any failed artifact is listed explicitly and causes exit code 2.

## Fixed source identities

- NIST: official final SP 800-218 PDF, SSDF v1.1, February 2022.
- MITRE: repository commit `f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7`, ATT&CK v20.1.

The MITRE release commit is unsigned according to GitHub's commit metadata. The acquisition manifest preserves that fact; do not describe it as a signed or cryptographically verified release.

## Boundaries

- Review-only source snapshot; not a corpus.
- No records are marked APPROVED.
- No approval ledger is generated or modified.
- No external reference is followed or downloaded.
- No content is automatically converted into training examples.
- Do not include third-party content without independent rights review.
- Preserve NIST attribution and the exact MITRE license/copyright notice.
- The normal corpus-preparation command remains blocked until actual record-by-record human approvals and all existing quality/quantity/split gates pass.

## Operator handoff

After running the command, retain the full terminal output and the manifest. A subsequent review can use the actual SHA-256 values and byte counts to inventory the source objects/pages. Do not report successful acquisition based on the presence of this script alone.
