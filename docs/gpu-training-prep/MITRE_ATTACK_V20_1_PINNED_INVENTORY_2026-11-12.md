# MITRE ATT&CK v20.1 — pinned source inventory

Date: 2026-11-12
Status: SOURCE VERSION AND LICENSE TEXT VERIFIED THROUGH GITHUB METADATA/API. DATA FILES NOT DOWNLOADED INTO AXYRON STAGING. NO TRAINING APPROVALS.

## Immutable source pin

- Repository: https://github.com/mitre-attack/attack-stix-data
- Branch at inspection: master
- Release commit: `f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7`
- Commit URL: https://github.com/mitre-attack/attack-stix-data/commit/f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7
- Commit message: `chore(release): prepare ATT&CK 20.1`
- Commit timestamp: 2026-11-05T16:32:00Z
- Commit signature status returned by GitHub: unsigned / not verified. This is recorded, not treated as a cryptographic signature.
- Release index confirms v20.1 for Enterprise, Mobile, and ICS, dated 2026-11-05: https://github.com/mitre-attack/attack-stix-data/blob/f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7/index.md

## Exact versioned collection objects

The following GitHub Git blob object IDs were returned when each path was resolved at the pinned commit. These are Git object identifiers (SHA-1), NOT SHA-256 file digests and NOT a substitute for downloading and hashing the raw bytes.

| Collection | Path | Git blob object ID |
|---|---|---|
| Enterprise | `enterprise-attack/enterprise-attack-20.1.json` | `4acfc94abd56693ca590ccab493c087deaa7cfb5` |
| Mobile | `mobile-attack/mobile-attack-20.1.json` | `4eed6e0d6578b0fc8fe6edb359c27b6079234bc2` |
| ICS | `ics-attack/ics-attack-20.1.json` | `5e484f6f10b049ffd953d84b34d15b4546e5c715` |

The GitHub contents API returned empty text bodies for these large JSON objects. Consequently, their raw bytes, byte lengths, and SHA-256 digests have NOT been captured in this workflow. Do not mark these artifacts as locally acquired or staged.

## License artifact

- Path at the pinned commit: `LICENSE.txt`
- Git blob object ID: `7d8dc97542672cc9ec78de1b643b5b39ca7e2fba`
- Pinned URL: https://github.com/mitre-attack/attack-stix-data/blob/f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7/LICENSE.txt
- The retrieved license text grants a non-exclusive, royalty-free license to use ATT&CK for research, development, and commercial purposes, conditioned on reproducing MITRE's copyright designation and license in copies.
- Required notice from the retrieved text: `© 2026 The MITRE Corporation. This work is reproduced and distributed with the permission of The MITRE Corporation.`
- The license text also disclaims completeness of ATT&CK and provides the material on an "AS IS" basis.
- Git blob object ID above is NOT a SHA-256 digest. A raw-byte SHA-256 and a locally retained exact license file remain required before source ingestion.

## Content-level restrictions

1. Keep ATT&CK content distinct from linked external references. Do not ingest third-party reference text, linked documents, logos, or other external content without separately verified rights.
2. Preserve MITRE's exact notice and license text with any permitted copy or derivative.
3. Do not imply MITRE endorsement or claim ATT&CK is exhaustive.
4. Any transformed training example still requires source locator, record hash, provenance, rights review, and an individual human approval-ledger entry.
5. Do not treat an object ID, version label, public availability, or source license as a human approval.

## Acquisition handoff

When the actual source files are downloaded to the controlled acquisition environment:
- verify the downloaded paths and exact versioned filenames;
- calculate SHA-256 over raw bytes (not Git object IDs);
- record UTC retrieval time and byte length;
- preserve the exact license text and calculate its SHA-256;
- parse only the pinned v20.1 collection files;
- retain STIX object IDs and source relationships;
- exclude external references unless independently cleared;
- stage candidate records only; do not approve them automatically.

## Training gate

This inventory does not change the existing corpus policy. No record is approved by this document. The corpus remains blocked until all quantity, quality, split, provenance, rights, and per-record human approval requirements pass. No training bundle or training run is authorized by this inventory.
