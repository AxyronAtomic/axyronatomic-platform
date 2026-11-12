# Cross-split near-duplicate audit

The optional audit helpers are:

- `atomic_native.cross_split_audit.audit_cross_split_near_duplicates` for caller-supplied `CorpusDocument` iterables.
- `atomic_native.cross_split_audit.audit_compact_manifest_near_duplicates` for a compact manifest on disk.

## Compact-manifest integration

The compact-manifest entry point first runs `verify_compact_manifest`. If verification succeeds, it streams each manifest-declared split through `iter_compact_split` and converts one record at a time into the audit input type. It reports the verified source manifest SHA-256, split counts, and verification mode. The split iterator copies the opened split descriptor into a disk-backed temporary snapshot, verifies its complete SHA-256, byte count, and JSONL record count, and only then yields records. This prevents a consumer that stops early from processing an unverified file prefix; it trades an additional sequential disk read and temporary disk space for that integrity boundary.

Example:

```python
from atomic_native.cross_split_audit import audit_compact_manifest_near_duplicates

report = audit_compact_manifest_near_duplicates(
    "/path/to/corpus/manifest.json",
    max_findings=1000,
    max_total_candidates=100_000,
    max_shingles_per_document=4096,
    max_total_shingles=100_000,
)
```

The verification pass and audit pass read the split files separately. This intentionally favors a verified input boundary over a single-pass shortcut. The helper is manual and optional; it is not automatically invoked by training or preflight.

## Memory and approximation boundaries

The audit now has independent budgets for:

- `max_total_candidates`: maximum retained candidate documents.
- `max_shingles_per_document`: maximum retained shingle hashes for one document.
- `max_total_shingles`: maximum retained shingle hashes across all candidate documents.
- `max_findings`: maximum returned findings.

Shingles are selected using deterministic bottom-k SHA-256 sampling. The sampler scans the document but retains only the smallest configured hash values, so its shingle-set memory is bounded by the per-document limit. The global cache evicts oldest candidate documents until both candidate-count and total-shingle budgets are satisfied. The reported Jaccard values are therefore approximate, even beyond the audit's already approximate bucket retrieval. Reports remain `complete: false`; a missing finding is not evidence that no near duplicate exists.

## Safety and behavior

- The audit is read-only: it does not move, rewrite, or delete documents.
- Findings include both split names, document IDs, and the measured approximate Jaccard score. They are review candidates, not automatic rejection decisions.
- Candidate retrieval is approximate. The report therefore sets `complete: false`; absence of findings is not proof that no near duplicates exist.
- Input iteration order affects which candidate documents survive bounded windows. Use deterministic input ordering for reproducible reports.
- The compact-manifest entry point verifies hashes and structure before auditing, but hashes are integrity checks, not proof of external rights or legal authorization.
- The memory budgets apply to retained candidate/shingle structures; the caller still owns the current document text and Python runtime overhead.

## Primary contamination control

Continue assigning stable `group_id` values to related source documents, versions, translations, chunks, and derived examples before splitting. Verify the compact manifest before training. The approximate audit is a supplementary review tool, not a replacement for group isolation, exact duplicate checks, provenance review, or human assessment.
