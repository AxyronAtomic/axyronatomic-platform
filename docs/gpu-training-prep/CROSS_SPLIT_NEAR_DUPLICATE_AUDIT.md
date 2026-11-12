# Cross-split near-duplicate audit

The optional audit helper is `atomic_native.cross_split_audit.audit_cross_split_near_duplicates`.

It accepts iterables of `CorpusDocument` grouped by `train`, `validation`, and/or `test`. It reports approximate Jaccard-shingle matches only when the candidate documents belong to different splits.

## Safety and behavior

- The audit is read-only: it does not move, rewrite, or delete documents.
- Findings include both split names, document IDs, and the measured Jaccard score. They are review candidates, not automatic rejection decisions.
- Candidate retrieval is bounded per bucket and per document. The report therefore sets `complete: false`; absence of findings is not proof that no near duplicates exist.
- The finding list is capped by `max_findings`; `findings_truncated` indicates that additional matches were encountered.
- Input iteration order affects which candidates survive bounded windows. Use deterministic input ordering for reproducible reports.
- This helper operates on documents explicitly supplied by the caller. It does not itself load or verify a compact manifest.

## Primary contamination control

Continue assigning stable `group_id` values to related source documents, versions, translations, chunks, and derived examples before splitting. Verify the compact manifest before training. The approximate audit is a supplementary review tool, not a replacement for group isolation, exact duplicate checks, provenance review, or human assessment.
