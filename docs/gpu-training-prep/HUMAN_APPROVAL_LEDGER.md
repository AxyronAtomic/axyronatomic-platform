# AXYRON ATOMIC — human approval ledger v1

The VPS preparation gate requires one ledger entry for every training and evaluation JSONL row. The ledger is a traceability record, not a cryptographic identity system or legal opinion.

## File

Save as `data/domain/approved/approval_ledger.json`. Top-level format:

```json
{
  "format": "axyron-human-approval-ledger-v1",
  "entries": []
}
```

## Required entry fields

| Field | Requirement |
|---|---|
| `id` | Exact record ID from its JSONL row |
| `role` | `training` or `evaluation` |
| `approval_reference` | Human review reference; must exactly match the JSONL row |
| `decision` | Must be exactly `APPROVED` |
| `reviewer` | Accountable human reviewer identity/name or role |
| `reviewed_at` | ISO-8601 timestamp including timezone |
| `content_sha256` | SHA-256 of normalized `text` for training, or normalized `prompt + newline + completion` for evaluation |
| `source`, `license`, `provenance`, `authorization` | Exact values copied from the corresponding row |
| `evidence_uri` | HTTPS, URN, or record reference locating the actual review evidence |
| `evidence_sha256` | SHA-256 of the retained evidence artifact |

## Example shape (illustrative only)

```json
{
  "format": "axyron-human-approval-ledger-v1",
  "entries": [
    {
      "id": "replace-with-real-record-id",
      "role": "training",
      "approval_reference": "replace-with-real-review-id",
      "decision": "APPROVED",
      "reviewer": "replace-with-accountable-human-reviewer",
      "reviewed_at": "2026-11-12T15:00:00Z",
      "content_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "source": "exact-source-name",
      "license": "exact-license-expression",
      "provenance": "immutable-source-revision-and-record-location",
      "authorization": "https://example.invalid/replace-with-permission-record",
      "evidence_uri": "record:replace-with-retained-review-evidence",
      "evidence_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  ]
}
```

Do not copy placeholder values or mark records approved merely to make the tool pass. The evidence artifact must exist, be retained, and explicitly cover commercial model training, modification, and intended model/service distribution. Review each source's license obligations and third-party material independently.

The preparation script checks exact record coverage, duplicate ledger keys, decision, timestamp shape, evidence hash shape, metadata equality, and content hash equality. It does **not** fetch or verify the evidence URI, verify the evidence file's hash, authenticate the reviewer, decide whether a license permits commercial training, or assess privacy, security, factual quality, or copyright exceptions. Those remain mandatory human review tasks.
