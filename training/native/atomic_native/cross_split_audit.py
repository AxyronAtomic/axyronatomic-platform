"""Approximate cross-split contamination audit for corpus documents.

This audit reports candidates; it never deletes or moves records. Candidate
retrieval is deliberately bounded and therefore cannot guarantee discovery of
all near duplicates. Stable group_id metadata remains the primary control.
"""
from __future__ import annotations

from collections import defaultdict
from typing import Iterable, Mapping

from .corpus import CorpusDocument, normalize_text
from .data_pipeline import DataPipelineConfig, jaccard, shingles

SPLITS = ("train", "validation", "test")


def audit_cross_split_near_duplicates(
    splits: Mapping[str, Iterable[CorpusDocument]],
    config: DataPipelineConfig | None = None,
    *,
    max_findings: int = 1000,
) -> dict:
    """Return bounded near-duplicate candidates found across distinct splits.

    Each bucket retains at most max_near_dup_candidates prior documents.
    Candidate comparisons are capped per input document. Results are
    deterministic for deterministic input iteration order.
    """
    config = config or DataPipelineConfig()
    config.validate()
    if not isinstance(max_findings, int) or isinstance(max_findings, bool) or max_findings < 1:
        raise ValueError("max_findings_must_be_positive_integer")
    if not isinstance(splits, Mapping) or set(splits) - set(SPLITS):
        raise ValueError("invalid_split_mapping")
    buckets: dict[str, list[tuple[str, str, set[str]]]] = defaultdict(list)
    findings: list[dict] = []
    documents_seen = 0
    comparisons = 0
    findings_truncated = False
    candidate_limit = config.max_near_dup_candidates

    for split in SPLITS:
        for document in splits.get(split, ()):
            if not isinstance(document, CorpusDocument):
                raise ValueError("split_item_must_be_corpus_document")
            text = normalize_text(document.text)
            current = shingles(text, config.near_dup_shingle_size)
            keys = tuple(sorted(current)[:8]) or ("empty",)
            candidate_map: dict[tuple[str, str], set[str]] = {}
            for key in keys:
                for prior_split, prior_id, prior_shingles in buckets.get(key, ())[-candidate_limit:]:
                    if prior_split != split:
                        candidate_map[(prior_split, prior_id)] = prior_shingles

            ranked = sorted(candidate_map.items(), key=lambda item: item[0])
            for (prior_split, prior_id), prior_shingles in ranked[:candidate_limit]:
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

            for key in keys:
                bucket = buckets[key]
                bucket.append((split, document.id, current))
                if len(bucket) > candidate_limit:
                    del bucket[:-candidate_limit]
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
        "complete": False,
        "limitations": [
            "Approximate bucket retrieval can miss related documents.",
            "Only supplied documents and the bounded candidate window are examined.",
            "A finding is a review candidate, not proof of semantic duplication.",
            "This audit does not replace stable group_id assignment or manifest verification.",
            "No document is modified, moved, or deleted.",
        ],
    }
