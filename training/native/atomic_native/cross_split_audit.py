"""Approximate cross-split contamination audit for corpus documents.

This audit reports candidates; it never deletes or moves records. Candidate
retrieval is deliberately bounded and therefore cannot guarantee discovery of
all near duplicates. Stable group_id metadata remains the primary control.
"""
from __future__ import annotations

from collections import defaultdict, OrderedDict
from typing import Iterable, Mapping

from .corpus import CorpusDocument, normalize_text
from .data_pipeline import DataPipelineConfig, jaccard, shingles

SPLITS = ("train", "validation", "test")


def audit_cross_split_near_duplicates(
    splits: Mapping[str, Iterable[CorpusDocument]],
    config: DataPipelineConfig | None = None,
    *,
    max_findings: int = 1000,
    max_total_candidates: int = 100_000,
) -> dict:
    """Return bounded near-duplicate candidates found across distinct splits.

    Each bucket retains references to at most max_near_dup_candidates prior
    documents, while the global candidate store is capped by
    max_total_candidates. Results are deterministic for deterministic input
    iteration order.
    """
    config = config or DataPipelineConfig()
    config.validate()
    if not isinstance(max_findings, int) or isinstance(max_findings, bool) or max_findings < 1:
        raise ValueError("max_findings_must_be_positive_integer")
    if not isinstance(max_total_candidates, int) or isinstance(max_total_candidates, bool) or max_total_candidates < 1:
        raise ValueError("max_total_candidates_must_be_positive_integer")
    if not isinstance(splits, Mapping) or set(splits) - set(SPLITS):
        raise ValueError("invalid_split_mapping")

    buckets: dict[str, list[int]] = defaultdict(list)
    candidate_store: OrderedDict[int, tuple[str, str, set[str], tuple[str, ...]]] = OrderedDict()
    findings: list[dict] = []
    documents_seen = 0
    comparisons = 0
    findings_truncated = False
    peak_retained_candidates = 0
    candidate_limit = config.max_near_dup_candidates
    next_candidate_id = 0

    for split in SPLITS:
        for document in splits.get(split, ()):
            if not isinstance(document, CorpusDocument):
                raise ValueError("split_item_must_be_corpus_document")
            text = normalize_text(document.text)
            current = shingles(text, config.near_dup_shingle_size)
            keys = tuple(sorted(current)[:8]) or ("empty",)
            candidate_ids: set[int] = set()
            for key in keys:
                candidate_ids.update(buckets.get(key, ())[-candidate_limit:])

            ranked = []
            for candidate_id in candidate_ids:
                prior = candidate_store.get(candidate_id)
                if prior is not None and prior[0] != split:
                    ranked.append((prior[0], prior[1], candidate_id, prior[2]))
            ranked.sort(key=lambda item: (item[0], item[1], item[2]))

            for prior_split, prior_id, _candidate_id, prior_shingles in ranked[:candidate_limit]:
                comparisons += 1
                score = jaccard(current, prior_shingles)
                if score >= config.near_dup_jaccard_threshold:
                    if len(findings) < max_findings:
                        findings.append({
                            "left_split": prior_split,
                            "left_id": prior_id,
                            "right_split": split,
                            "right_id": document.id,
                            "jaccard": round(score, 6),
                        })
                    else:
                        findings_truncated = True

            candidate_id = next_candidate_id
            next_candidate_id += 1
            candidate_store[candidate_id] = (split, document.id, current, keys)
            for key in keys:
                bucket = buckets[key]
                bucket.append(candidate_id)
                if len(bucket) > candidate_limit:
                    del bucket[:-candidate_limit]

            while len(candidate_store) > max_total_candidates:
                expired_id, expired = candidate_store.popitem(last=False)
                for key in expired[3]:
                    bucket = buckets.get(key)
                    if bucket is not None:
                        try:
                            bucket.remove(expired_id)
                        except ValueError:
                            pass
                        if not bucket:
                            buckets.pop(key, None)

            peak_retained_candidates = max(peak_retained_candidates, len(candidate_store))
            documents_seen += 1

    return {
        "format": "axyron-cross-split-near-duplicate-audit-v1",
        "documents_seen": documents_seen,
        "candidate_comparisons": comparisons,
        "findings": findings,
        "findings_truncated": findings_truncated,
        "threshold": config.near_dup_jaccard_threshold,
        "shingle_size": config.near_dup_shingle_size,
        "candidate_limit_per_bucket": candidate_limit,
        "candidate_memory_limit": max_total_candidates,
        "peak_retained_candidates": peak_retained_candidates,
        "complete": False,
        "limitations": [
            "Approximate bucket retrieval can miss related documents.",
            "Only supplied documents and the bounded candidate window are examined.",
            "A finding is a review candidate, not proof of semantic duplication.",
            "This audit does not replace stable group_id assignment or manifest verification.",
            "No document is modified, moved, or deleted.",
        ],
    }


def audit_compact_manifest_near_duplicates(
    manifest_path: str,
    config: DataPipelineConfig | None = None,
    *,
    max_findings: int = 1000,
    max_total_candidates: int = 100_000,
) -> dict:
    """Verify and audit a compact manifest without materializing its corpus.

    The manifest is verified first. Each split is then streamed from its
    manifest-declared JSONL file. The audit's candidate cache has a global
    document-count limit; findings remain approximate and non-authoritative.
    """
    from .compact_manifest import iter_compact_split, verify_compact_manifest

    verification = verify_compact_manifest(manifest_path)
    if not verification.get("ok"):
        raise ValueError("compact_manifest_verification_failed")

    def documents(split: str):
        for row in iter_compact_split(manifest_path, split):
            yield CorpusDocument(
                id=row["id"],
                text=row["text"],
                source=row["source"],
                license=row["license"],
                provenance=row["provenance"],
                authorization=row["authorization"],
            )

    report = audit_cross_split_near_duplicates(
        {split: documents(split) for split in SPLITS},
        config,
        max_findings=max_findings,
        max_total_candidates=max_total_candidates,
    )
    report["source_manifest_sha256"] = verification["manifest_sha256"]
    report["source_manifest_verified"] = True
    report["source_manifest_counts"] = verification["counts"]
    report["source_manifest_verification_mode"] = verification["verification"]["mode"]
    return report
