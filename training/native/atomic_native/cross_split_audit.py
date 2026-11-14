"""Approximate cross-split contamination audit for corpus documents.

This audit reports candidates; it never deletes or moves records. Candidate
retrieval and retained shingle samples are deliberately bounded, so it cannot
guarantee discovery of all near duplicates. Stable group_id metadata remains
the primary control.
"""
from __future__ import annotations

import hashlib
import heapq
from collections import defaultdict, OrderedDict
from dataclasses import dataclass
from typing import Iterable, Mapping

from .config import sha256_text
from .corpus import CorpusDocument, normalize_text

SPLITS = ("train", "validation", "test")


def jaccard(left: set[str], right: set[str]) -> float:
    if not left and not right:
        return 1.0
    union = left | right
    if not union:
        return 0.0
    return len(left & right) / len(union)


@dataclass
class DataPipelineConfig:
    min_chars: int = 1
    near_dup_shingle_size: int = 3
    near_dup_jaccard_threshold: float = 0.5
    max_near_dup_candidates: int = 20

    def validate(self) -> None:
        if not isinstance(self.min_chars, int) or isinstance(self.min_chars, bool) or self.min_chars < 0:
            raise ValueError("min_chars_must_be_non_negative_integer")
        if not isinstance(self.near_dup_shingle_size, int) or isinstance(self.near_dup_shingle_size, bool) or self.near_dup_shingle_size < 1:
            raise ValueError("near_dup_shingle_size_must_be_positive_integer")
        value = self.near_dup_jaccard_threshold
        if not isinstance(value, (int, float)) or isinstance(value, bool) or value != value or value < 0.0 or value > 1.0:
            raise ValueError("near_dup_jaccard_threshold_must_be_between_0_and_1")
        if not isinstance(self.max_near_dup_candidates, int) or isinstance(self.max_near_dup_candidates, bool) or self.max_near_dup_candidates < 1:
            raise ValueError("max_near_dup_candidates_must_be_positive_integer")


def _bounded_shingles(text: str, size: int, limit: int) -> set[str]:
    """Return a deterministic bottom-k SHA-256 sample using O(limit) memory.

    The smallest digest values are retained. This is a stable sample, not the
    complete shingle set; Jaccard scores computed from it are approximate.
    """
    normalized = normalize_text(text).lower()
    if len(normalized) <= size:
        return {sha256_text(normalized)}

    heap: list[int] = []
    selected: set[int] = set()
    for offset in range(len(normalized) - size + 1):
        digest = int.from_bytes(
            hashlib.sha256(
                normalized[offset:offset + size].encode("utf-8")
            ).digest(),
            "big",
        )
        if digest in selected:
            continue
        reverse_digest = -digest
        if len(heap) < limit:
            heapq.heappush(heap, reverse_digest)
            selected.add(digest)
        elif reverse_digest > heap[0]:
            removed = -heapq.heapreplace(heap, reverse_digest)
            selected.remove(removed)
            selected.add(digest)
    return {f"{digest:064x}" for digest in selected}


def _validate_limit(name: str, value: int) -> None:
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise ValueError(f"{name}_must_be_positive_integer")


def audit_cross_split_near_duplicates(
    splits: Mapping[str, Iterable[CorpusDocument]],
    config: DataPipelineConfig | None = None,
    *,
    max_findings: int = 1000,
    max_total_candidates: int = 100_000,
    max_shingles_per_document: int = 4096,
    max_total_shingles: int = 100_000,
) -> dict:
    """Return bounded near-duplicate candidates found across distinct splits.

    Candidate documents and retained shingle hashes have independent global
    budgets. Per-document shingle sampling uses deterministic bottom-k hashes.
    """
    config = config or DataPipelineConfig()
    config.validate()
    _validate_limit("max_findings", max_findings)
    _validate_limit("max_total_candidates", max_total_candidates)
    _validate_limit("max_shingles_per_document", max_shingles_per_document)
    _validate_limit("max_total_shingles", max_total_shingles)
    if not isinstance(splits, Mapping) or set(splits) - set(SPLITS):
        raise ValueError("invalid_split_mapping")

    shingle_sample_limit = min(max_shingles_per_document, max_total_shingles)
    buckets: dict[str, list[int]] = defaultdict(list)
    candidate_store: OrderedDict[int, tuple[str, str, set[str], tuple[str, ...]]] = OrderedDict()
    findings: list[dict] = []
    documents_seen = 0
    comparisons = 0
    findings_truncated = False
    peak_retained_candidates = 0
    peak_retained_shingles = 0
    retained_shingles = 0
    candidate_limit = config.max_near_dup_candidates
    next_candidate_id = 0

    for split in SPLITS:
        for document in splits.get(split, ()):
            if not isinstance(document, CorpusDocument):
                raise ValueError("split_item_must_be_corpus_document")
            current = _bounded_shingles(
                document.text, config.near_dup_shingle_size, shingle_sample_limit
            )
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
                            "score_is_approximate": True,
                        })
                    else:
                        findings_truncated = True

            candidate_id = next_candidate_id
            next_candidate_id += 1
            candidate_store[candidate_id] = (split, document.id, current, keys)
            retained_shingles += len(current)
            for key in keys:
                bucket = buckets[key]
                bucket.append(candidate_id)
                if len(bucket) > candidate_limit:
                    del bucket[:-candidate_limit]

            while (
                len(candidate_store) > max_total_candidates
                or retained_shingles > max_total_shingles
            ):
                expired_id, expired = candidate_store.popitem(last=False)
                retained_shingles -= len(expired[2])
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
            peak_retained_shingles = max(peak_retained_shingles, retained_shingles)
            documents_seen += 1

    return {
        "format": "axyron-cross-split-near-duplicate-audit-v2",
        "documents_seen": documents_seen,
        "candidate_comparisons": comparisons,
        "findings": findings,
        "findings_truncated": findings_truncated,
        "threshold": config.near_dup_jaccard_threshold,
        "shingle_size": config.near_dup_shingle_size,
        "candidate_limit_per_bucket": candidate_limit,
        "candidate_memory_limit": max_total_candidates,
        "peak_retained_candidates": peak_retained_candidates,
        "shingle_sample_method": "deterministic_bottom_k_sha256",
        "max_shingles_per_document": max_shingles_per_document,
        "effective_shingles_per_document_limit": shingle_sample_limit,
        "shingle_memory_limit": max_total_shingles,
        "peak_retained_shingles": peak_retained_shingles,
        "complete": False,
        "limitations": [
            "Approximate bucket retrieval can miss related documents.",
            "Per-document bottom-k shingle sampling makes Jaccard scores approximate.",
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
    max_shingles_per_document: int = 4096,
    max_total_shingles: int = 100_000,
) -> dict:
    """Verify and audit a compact manifest without materializing its corpus.

    The manifest is verified first. Each split is then streamed from its
    manifest-declared JSONL file. Candidate and shingle caches are bounded;
    results remain approximate and non-authoritative.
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
        max_shingles_per_document=max_shingles_per_document,
        max_total_shingles=max_total_shingles,
    )
    report["source_manifest_sha256"] = verification["manifest_sha256"]
    report["source_manifest_verified"] = True
    report["source_manifest_counts"] = verification["counts"]
    report["source_manifest_verification_mode"] = verification["verification"]["mode"]
    return report
