# Compact corpus split isolation

## Contract

The compact JSONL ingester accepts an optional top-level `group_id` string on each record.

- Records with the same normalized `group_id` are assigned to the same train, validation, or test split.
- A supplied value must be a non-empty string. It is trimmed before it is stored and hashed.
- If `group_id` is absent, the document `id` is used as the grouping key. This preserves compatibility with existing JSONL inputs.
- The compact split files preserve an explicitly supplied `group_id`.
- The verifier recomputes the expected split from `group_id` (or `id` for legacy records) and rejects records stored in a different split. It does not authenticate who supplied the group metadata or prevent an actor who can rewrite the corpus and regenerate all hashes from changing it.
- Group assignment is deterministic for a fixed seed and split-ratio configuration.

## Producer requirements

Dataset preparation must assign the same stable `group_id` to every document that could leak information across partitions. Suitable examples include:

- all chunks extracted from one source document;
- revisions or translations of the same underlying document;
- question/answer pairs or other records derived from one example;
- adjacent windows or overlapping segments from one original sequence.

Use an opaque, stable source-family identifier. Do not use a broad label such as a whole publisher, topic, or website unless the intention is to keep that entire collection in one split. Do not invent group IDs from each chunk's own ID: that simply reproduces document-level splitting.

## Guarantees and limitations

This mechanism prevents cross-split leakage only for relationships correctly represented by a shared `group_id`. Missing, incorrect, or inconsistent upstream group metadata cannot be inferred reliably by the splitter.

Exact duplicate text and duplicate document IDs continue to be rejected by compact ingestion. The current compact ingester does not perform semantic or near-duplicate detection. The separate data-pipeline near-duplicate index uses bounded candidate windows and is approximate; it must not be described as a complete corpus-wide guarantee or as a substitute for group IDs.

A successful manifest verification proves structural integrity and deterministic assignment under the recorded metadata. It does not prove legal rights, source ownership, or the semantic completeness of group metadata.
