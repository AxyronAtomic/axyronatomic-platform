"""Foundational dataset pipeline for the native engine.

Capabilities implemented here:

* streaming JSONL ingestion with corpus metadata validation;
* deterministic quality filtering (length, control characters, repetition);
* exact and near-duplicate removal (shingle Jaccard);
* tokenization with explicit document separators and sequence packing;
* PyTorch Dataset/IterableDataset plus a multi-worker DataLoader factory;
* append-only corpus registry so new dataset versions never destroy old ones;
* pipeline manifests binding source manifest, tokenizer, code revision and
  packed-data hashes.

This module does not download datasets. Callers must supply authorized,
license-cleared local files. Split contamination is enforced by the corpus
manifest layer (``dataset.assert_no_contamination``) before packing.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import random
import tempfile
import unicodedata
from dataclasses import dataclass, asdict
from typing import Iterable, Iterator, Sequence

try:
    import torch
    from torch.utils.data import Dataset, IterableDataset, DataLoader
    _TORCH_AVAILABLE = True
except ImportError:  # pragma: no cover
    torch = None  # type: ignore[assignment]
    Dataset = object  # type: ignore[assignment,misc]
    IterableDataset = object  # type: ignore[assignment,misc]
    DataLoader = None  # type: ignore[assignment]
    _TORCH_AVAILABLE = False


def _require_torch() -> None:
    if not _TORCH_AVAILABLE:
        raise ImportError("PyTorch is required for the dataset pipeline")

from .config import sha256_text, stable_json
from .corpus import CorpusDocument, normalize_text, validate_corpus_metadata

PIPELINE_MANIFEST_VERSION = "atomic-packed-pipeline-v1"
REGISTRY_VERSION = "atomic-corpus-registry-v1"
REQUIRED_FIELDS = ("id", "text", "source", "license", "provenance", "authorization")


@dataclass
class DataPipelineConfig:
    min_chars: int = 16
    max_chars: int | None = None
    max_non_printable_ratio: float = 0.1
    max_repeated_char_run: int = 200
    min_unique_char_ratio: float = 0.02
    near_dup_shingle_size: int = 5
    near_dup_jaccard_threshold: float = 0.9
    max_near_dup_candidates: int = 200
    seed: int = 42

    def validate(self) -> None:
        integer_fields = {
            "min_chars": self.min_chars,
            "max_repeated_char_run": self.max_repeated_char_run,
            "near_dup_shingle_size": self.near_dup_shingle_size,
            "max_near_dup_candidates": self.max_near_dup_candidates,
            "seed": self.seed,
        }
        for name, value in integer_fields.items():
            if not isinstance(value, int) or isinstance(value, bool):
                raise ValueError(f"invalid_{name}")
        if self.min_chars < 1:
            raise ValueError("invalid_min_chars")
        if self.max_chars is not None:
            if not isinstance(self.max_chars, int) or isinstance(self.max_chars, bool):
                raise ValueError("invalid_max_chars")
            if self.max_chars < self.min_chars:
                raise ValueError("invalid_max_chars")
        ratio_fields = {
            "max_non_printable_ratio": self.max_non_printable_ratio,
            "min_unique_char_ratio": self.min_unique_char_ratio,
            "near_dup_jaccard_threshold": self.near_dup_jaccard_threshold,
        }
        for name, value in ratio_fields.items():
            if (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not math.isfinite(float(value))
            ):
                raise ValueError(f"invalid_{name}")
        if not 0.0 <= self.max_non_printable_ratio <= 1.0:
            raise ValueError("invalid_max_non_printable_ratio")
        if self.max_repeated_char_run < 1:
            raise ValueError("invalid_max_repeated_char_run")
        if not 0.0 <= self.min_unique_char_ratio <= 1.0:
            raise ValueError("invalid_min_unique_char_ratio")
        if self.near_dup_shingle_size < 1:
            raise ValueError("invalid_near_dup_shingle_size")
        if not 0.0 < self.near_dup_jaccard_threshold <= 1.0:
            raise ValueError("invalid_near_dup_jaccard_threshold")
        if self.max_near_dup_candidates < 1:
            raise ValueError("invalid_max_near_dup_candidates")


# ---------------------------------------------------------------------------
# Streaming ingestion
# ---------------------------------------------------------------------------
def iter_jsonl_documents(path: str, defaults: dict | None = None) -> Iterator[CorpusDocument]:
    defaults = defaults or {}
    with open(path, "r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid_jsonl_line:{line_number}") from exc
            if not isinstance(row, dict):
                raise ValueError(f"jsonl_line_must_be_object:{line_number}")
            merged = {**defaults, **row}
            missing = [field for field in REQUIRED_FIELDS if not merged.get(field)]
            if missing:
                raise ValueError(f"missing_corpus_fields:{line_number}:{','.join(missing)}")
            for field in REQUIRED_FIELDS:
                if not isinstance(merged[field], str):
                    raise ValueError(f"corpus_field_must_be_string:{line_number}:{field}")
            validate_corpus_metadata(merged)
            yield CorpusDocument(
                id=merged["id"], text=merged["text"], source=merged["source"],
                license=merged["license"], provenance=merged["provenance"],
                authorization=merged["authorization"],
            )


# ---------------------------------------------------------------------------
# Quality filtering
# ---------------------------------------------------------------------------
def _longest_repeated_run(text: str) -> int:
    longest = current = 1
    for index in range(1, len(text)):
        if text[index] == text[index - 1]:
            current += 1
            longest = max(longest, current)
        else:
            current = 1
    return longest


def quality_reason(text: str, config: DataPipelineConfig) -> str | None:
    """Return a rejection reason, or None if the document passes."""
    config.validate()
    if not isinstance(text, str):
        return "not_a_string"
    if len(text) < config.min_chars:
        return "too_short"
    if config.max_chars is not None and len(text) > config.max_chars:
        return "too_long"
    if not text.strip():
        return "empty"
    non_printable = sum(
        1 for char in text
        if unicodedata.category(char) in ("Cc", "Cf", "Cs", "Co", "Cn") and char not in "\n\r\t"
    )
    if non_printable / len(text) > config.max_non_printable_ratio:
        return "too_many_control_characters"
    if _longest_repeated_run(text) > config.max_repeated_char_run:
        return "excessive_repetition"
    if len(set(text)) / len(text) < config.min_unique_char_ratio:
        return "low_character_diversity"
    return None


# ---------------------------------------------------------------------------
# Deduplication
# ---------------------------------------------------------------------------
def shingles(text: str, size: int) -> set[str]:
    normalized = normalize_text(text).lower()
    if len(normalized) <= size:
        return {sha256_text(normalized)}
    return {sha256_text(normalized[index:index + size]) for index in range(len(normalized) - size + 1)}


def jaccard(left: set[str], right: set[str]) -> float:
    if not left and not right:
        return 1.0
    union = left | right
    if not union:
        return 1.0
    return len(left & right) / len(union)


class DeduplicationIndex:
    """Deterministic exact + near-duplicate index (memory-bounded candidates)."""

    def __init__(self, config: DataPipelineConfig | None = None):
        self.config = config or DataPipelineConfig()
        self.config.validate()
        self.exact_hashes: set[str] = set()
        self.buckets: dict[str, list[tuple[int, set[str]]]] = {}
        self.next_index = 0
        self.duplicates = 0
        self.near_duplicates = 0
        self.kept = 0

    def _bucket_keys(self, shingle_set: set[str]) -> tuple[str, ...]:
        # Multiple deterministic min-hash buckets improve recall over a single
        # minimum-shingle bucket while keeping candidate comparisons bounded.
        return tuple(sorted(shingle_set)[:8]) or ("empty",)

    def check(self, text: str) -> str | None:
        digest = sha256_text(normalize_text(text))
        if digest in self.exact_hashes:
            self.duplicates += 1
            return "exact_duplicate"
        current = shingles(text, self.config.near_dup_shingle_size)
        candidate_map: dict[int, set[str]] = {}
        for key in self._bucket_keys(current):
            bucket = self.buckets.get(key, [])
            for index, existing in bucket[-self.config.max_near_dup_candidates:]:
                candidate_map[index] = existing
        candidates = sorted(candidate_map.items(), key=lambda item: item[0], reverse=True)
        for _, existing in candidates[:self.config.max_near_dup_candidates]:
            if jaccard(current, existing) >= self.config.near_dup_jaccard_threshold:
                self.near_duplicates += 1
                return "near_duplicate"

        index = self.next_index
        self.next_index += 1
        for key in self._bucket_keys(current):
            bucket = self.buckets.setdefault(key, [])
            bucket.append((index, current))
            if len(bucket) > self.config.max_near_dup_candidates:
                del bucket[:-self.config.max_near_dup_candidates]
        self.exact_hashes.add(digest)
        self.kept += 1
        return None

    def report(self) -> dict:
        return {
            "kept": self.kept,
            "exact_duplicates": self.duplicates,
            "near_duplicates": self.near_duplicates,
            "threshold": self.config.near_dup_jaccard_threshold,
            "shingle_size": self.config.near_dup_shingle_size,
        }


def deduplicate_documents(documents: Iterable[CorpusDocument],
                          config: DataPipelineConfig | None = None) -> tuple[list[CorpusDocument], dict]:
    config = config or DataPipelineConfig()
    config.validate()
    index = DeduplicationIndex(config)
    kept: list[CorpusDocument] = []
    filtered: dict[str, int] = {}
    for document in documents:
        reason = quality_reason(document.text, config)
        if reason is not None:
            filtered[reason] = filtered.get(reason, 0) + 1
            continue
        duplicate = index.check(document.text)
        if duplicate is not None:
            filtered[duplicate] = filtered.get(duplicate, 0) + 1
            continue
        kept.append(document)
    report = index.report()
    report["filtered"] = filtered
    report["input"] = len(kept) + sum(filtered.values())
    return kept, report


# ---------------------------------------------------------------------------
# Tokenization and packing
# ---------------------------------------------------------------------------
@dataclass
class PackedCorpus:
    input_ids: "torch.Tensor"
    sequence_length: int
    tokenizer_hash: str
    document_count: int
    source_manifest_hash: str | None = None

    @property
    def num_tokens(self) -> int:
        return int(self.input_ids.numel())

    @property
    def num_sequences(self) -> int:
        return max(0, (self.num_tokens - 1) // self.sequence_length)

    def content_hash(self) -> str:
        _require_torch()
        import io
        buffer = io.BytesIO()
        torch.save({
            "input_ids": self.input_ids.to(torch.int32),
            "sequence_length": self.sequence_length,
            "tokenizer_hash": self.tokenizer_hash,
            "document_count": self.document_count,
            "source_manifest_hash": self.source_manifest_hash,
        }, buffer)
        return hashlib.sha256(buffer.getvalue()).hexdigest()


def pack_documents(documents: Sequence[CorpusDocument], tokenizer, sequence_length: int,
                   *, separator_token_id: int | None = None,
                   source_manifest_hash: str | None = None) -> PackedCorpus:
    _require_torch()
    if not isinstance(sequence_length, int) or isinstance(sequence_length, bool) or sequence_length < 2:
        raise ValueError("sequence_length_must_be_at_least_two")
    tokens: list[int] = []
    for document in documents:
        ids = tokenizer.encode(document.text)
        if separator_token_id is not None:
            ids = ids + [int(separator_token_id)]
        tokens.extend(ids)
    if len(tokens) <= sequence_length:
        raise ValueError("packed_corpus_too_small")
    # Keep one look-ahead token so the final next-token target has full length.
    usable = ((len(tokens) - 1) // sequence_length) * sequence_length + 1
    tensor = torch.tensor(tokens[:usable], dtype=torch.long)
    return PackedCorpus(
        input_ids=tensor,
        sequence_length=sequence_length,
        tokenizer_hash=tokenizer.hash(),
        document_count=len(documents),
        source_manifest_hash=source_manifest_hash,
    )


class PackedTokenDataset(Dataset):
    """Fixed packed corpus; each item is one (input, target) sequence."""

    def __init__(self, packed: PackedCorpus):
        _require_torch()
        if (not isinstance(packed.sequence_length, int) or isinstance(packed.sequence_length, bool)
                or packed.sequence_length < 1):
            raise ValueError("packed_corpus_sequence_length_invalid")
        if not isinstance(packed.input_ids, torch.Tensor) or packed.input_ids.ndim != 1:
            raise ValueError("packed_corpus_input_ids_must_be_1d_tensor")
        if packed.input_ids.numel() < packed.sequence_length + 1:
            raise ValueError("packed_corpus_too_small_for_targets")
        self.input_ids = packed.input_ids
        self.sequence_length = packed.sequence_length

    def __len__(self):
        return max(0, (self.input_ids.numel() - 1) // self.sequence_length)

    def __getitem__(self, index):
        if not isinstance(index, int) or isinstance(index, bool) or index < 0 or index >= len(self):
            raise IndexError("packed_token_dataset_index_out_of_range")
        start = index * self.sequence_length
        x = self.input_ids[start:start + self.sequence_length]
        y = self.input_ids[start + 1:start + self.sequence_length + 1]
        return x, y


class StreamingPackedDataset(IterableDataset):
    """Streams JSONL, applies quality filters, tokenizes and yields packed windows.

    Corpus-wide exact/near deduplication is a separate preprocessing step via
    ``deduplicate_documents``. This iterable intentionally does not retain a
    global deduplication index across workers/ranks.

    When a distributed rank and world size are provided, documents are sharded
    deterministically by document index so ranks do not duplicate output work.
    """

    def __init__(self, path: str, tokenizer, sequence_length: int, *,
                 config: DataPipelineConfig | None = None,
                 defaults: dict | None = None,
                 separator_token_id: int | None = None,
                 shuffle_buffer: int = 1000,
                 rank: int = 0, world_size: int = 1,
                 seed: int = 42):
        _require_torch()
        if not isinstance(sequence_length, int) or isinstance(sequence_length, bool) or sequence_length < 2:
            raise ValueError("sequence_length_must_be_at_least_two")
        if not isinstance(shuffle_buffer, int) or isinstance(shuffle_buffer, bool) or shuffle_buffer < 0:
            raise ValueError("invalid_shuffle_buffer")
        if not isinstance(world_size, int) or isinstance(world_size, bool) or world_size < 1:
            raise ValueError("invalid_streaming_world_size")
        if not isinstance(rank, int) or isinstance(rank, bool) or rank < 0 or rank >= world_size:
            raise ValueError("invalid_streaming_rank")
        self.path = path
        self.tokenizer = tokenizer
        self.sequence_length = sequence_length
        self.config = config or DataPipelineConfig(seed=seed)
        self.config.validate()
        self.defaults = defaults or {}
        self.separator_token_id = separator_token_id
        self.shuffle_buffer = shuffle_buffer
        self.rank = rank
        self.world_size = world_size
        self.seed = seed

    def _window_stream(self):
        rng = random.Random(self.seed)
        buffer: list[list[int]] = []
        pending: list[int] = []
        document_index = 0
        for document in iter_jsonl_documents(self.path, self.defaults):
            if document_index % self.world_size != self.rank:
                document_index += 1
                continue
            document_index += 1
            if quality_reason(document.text, self.config) is not None:
                continue
            ids = self.tokenizer.encode(document.text)
            if self.separator_token_id is not None:
                ids = ids + [int(self.separator_token_id)]
            if self.shuffle_buffer:
                buffer.append(ids)
                if len(buffer) >= self.shuffle_buffer:
                    rng.shuffle(buffer)
                    while buffer:
                        pending.extend(buffer.pop())
            else:
                pending.extend(ids)
            while len(pending) >= self.sequence_length + 1:
                x = torch.tensor(pending[:self.sequence_length], dtype=torch.long)
                y = torch.tensor(pending[1:self.sequence_length + 1], dtype=torch.long)
                del pending[:self.sequence_length]
                yield (x, y)
        if self.shuffle_buffer and buffer:
            rng.shuffle(buffer)
            while buffer:
                pending.extend(buffer.pop())
        while len(pending) >= self.sequence_length + 1:
            x = torch.tensor(pending[:self.sequence_length], dtype=torch.long)
            y = torch.tensor(pending[1:self.sequence_length + 1], dtype=torch.long)
            del pending[:self.sequence_length]
            yield (x, y)

    def __iter__(self):
        worker_info = torch.utils.data.get_worker_info()
        if worker_info is not None:
            # Each worker gets a disjoint slice using a combined rank offset.
            combined_rank = self.rank * worker_info.num_workers + worker_info.id
            combined_world = self.world_size * worker_info.num_workers
            shard = StreamingPackedDataset(
                self.path, self.tokenizer, self.sequence_length,
                config=self.config, defaults=self.defaults,
                separator_token_id=self.separator_token_id,
                shuffle_buffer=self.shuffle_buffer,
                rank=combined_rank, world_size=combined_world,
                seed=self.seed + worker_info.id,
            )
            yield from shard._window_stream()
            return
        yield from self._window_stream()


@dataclass(frozen=True)
class StreamSourceSpec:
    """Resolvable, hash-bound description of one streaming data split."""

    split: str
    sequence_length: int
    tokenizer_hash: str
    manifest_hash: str
    path: str | None = None
    path_sha256: str | None = None
    documents: tuple[CorpusDocument, ...] | None = None
    seed: int = 42
    rank: int = 0
    world_size: int = 1
    deduplicate: bool = False
    manifest_path: str | None = None
    compact: bool = False

    def validate(self) -> None:
        if self.split not in ("train", "validation", "test"):
            raise ValueError("invalid_split")
        if (
            not isinstance(self.sequence_length, int)
            or isinstance(self.sequence_length, bool)
            or self.sequence_length < 2
        ):
            raise ValueError("sequence_length_must_be_at_least_two")
        if not isinstance(self.seed, int) or isinstance(self.seed, bool):
            raise ValueError("stream_seed_must_be_integer")
        if (
            not isinstance(self.world_size, int)
            or isinstance(self.world_size, bool)
            or self.world_size < 1
            or not isinstance(self.rank, int)
            or isinstance(self.rank, bool)
            or not 0 <= self.rank < self.world_size
        ):
            raise ValueError("invalid_rank_or_world_size")
        if not isinstance(self.deduplicate, bool) or not isinstance(self.compact, bool):
            raise ValueError("stream_source_flags_must_be_boolean")
        if not isinstance(self.tokenizer_hash, str) or not self.tokenizer_hash:
            raise ValueError("stream_tokenizer_hash_required")
        if not isinstance(self.manifest_hash, str) or not self.manifest_hash:
            raise ValueError("stream_manifest_hash_required")
        if self.path_sha256 is not None and (
            not isinstance(self.path_sha256, str)
            or len(self.path_sha256) != 64
            or any(character not in "0123456789abcdef" for character in self.path_sha256)
        ):
            raise ValueError("stream_path_sha256_invalid")
        if self.compact:
            if not isinstance(self.manifest_path, str) or not self.manifest_path:
                raise ValueError("compact_stream_source_requires_manifest_path")
        else:
            if self.path is None and self.documents is None:
                raise ValueError("stream_source_requires_path_or_documents")
            if self.path is not None and self.documents is not None:
                raise ValueError("stream_source_must_not_have_path_and_documents")
            if self.path is not None and (not isinstance(self.path, str) or not self.path):
                raise ValueError("stream_source_path_invalid")
            if self.documents is not None:
                if not isinstance(self.documents, (tuple, list)) or any(
                    not isinstance(document, CorpusDocument) for document in self.documents
                ):
                    raise ValueError("stream_source_documents_invalid")

    def fingerprint(self) -> str:
        self.validate()
        body = {
            "format": "atomic-stream-source-v1",
            "split": self.split,
            "sequence_length": self.sequence_length,
            "tokenizer_hash": self.tokenizer_hash,
            "manifest_hash": self.manifest_hash,
            "path_sha256": self.path_sha256,
            "document_count": None if self.documents is None else len(self.documents),
            "seed": self.seed,
            "deduplicate": self.deduplicate,
            "compact": self.compact,
        }
        return sha256_text(stable_json(body))

    def document_factory(self):
        if self.compact:
            from .compact_manifest import iter_compact_split
            for row in iter_compact_split(self.manifest_path, self.split):
                yield CorpusDocument(
                    id=row["id"], text=row["text"], source=row["source"],
                    license=row["license"], provenance=row["provenance"],
                    authorization=row["authorization"],
                )
            return
        if self.path is not None:
            yield from iter_jsonl_documents(self.path)
            return
        yield from iter(self.documents or ())


class StreamingTokenWindows:
    """Deterministic, bounded-memory token windows from a split source.

    Documents are sharded by document index for rank/worker isolation. Windows
    are yielded in file order (no shuffle) so a resume can skip exactly the
    windows already consumed. Only one window is materialized at a time.
    """

    def __init__(self, spec: StreamSourceSpec, tokenizer, *,
                 config: DataPipelineConfig | None = None,
                 separator_token_id: int | None = None,
                 separator_text: str | None = "\n\n"):
        spec.validate()
        if spec.tokenizer_hash != tokenizer.hash():
            raise ValueError("stream_tokenizer_hash_mismatch")
        self.spec = spec
        self.tokenizer = tokenizer
        self.config = config or DataPipelineConfig(seed=spec.seed)
        self.config.validate()
        self.separator_token_id = separator_token_id
        self.separator_ids = list(tokenizer.encode(separator_text)) if separator_text else []

    def iter_sharded_documents(self):
        """Yield the disjoint document shard owned by this rank.

        Records are assigned by global JSONL position: rank r owns indices where
        ``index % world_size == r``. The union over all ranks is the full split;
        the first ``records % world_size`` ranks receive one extra record.
        """
        for index, document in enumerate(self.spec.document_factory()):
            if index % self.spec.world_size == self.spec.rank:
                yield document

    def _selected_documents(self):
        deduper = DeduplicationIndex(self.config) if self.spec.deduplicate else None
        for document in self.iter_sharded_documents():
            if quality_reason(document.text, self.config) is not None:
                continue
            if deduper is not None and deduper.check(document.text) is not None:
                continue
            yield document

    def _window_stream(self):
        pending: list[int] = []
        for document in self._selected_documents():
            ids = self.tokenizer.encode(document.text)
            if self.separator_token_id is not None:
                ids = ids + [int(self.separator_token_id)]
            ids = ids + self.separator_ids
            pending.extend(ids)
            while len(pending) >= self.spec.sequence_length + 1:
                x = torch.tensor(pending[:self.spec.sequence_length], dtype=torch.long)
                y = torch.tensor(pending[1:self.spec.sequence_length + 1], dtype=torch.long)
                del pending[:self.spec.sequence_length]
                yield x, y
        while len(pending) >= self.spec.sequence_length + 1:
            x = torch.tensor(pending[:self.spec.sequence_length], dtype=torch.long)
            y = torch.tensor(pending[1:self.spec.sequence_length + 1], dtype=torch.long)
            del pending[:self.spec.sequence_length]
            yield x, y

    def window_stats(self) -> dict:
        """Count selected documents, tokens and full windows without tensors.

        The calculation mirrors ``_window_stream`` exactly: windows use a stride
        of ``sequence_length`` with one token of overlap, so a stream with ``n``
        tokens yields ``max(0, (n - 1) // sequence_length)`` windows.
        """
        documents = 0
        tokens = 0
        for document in self._selected_documents():
            documents += 1
            ids = self.tokenizer.encode(document.text)
            if self.separator_token_id is not None:
                tokens += 1
            tokens += len(ids) + len(self.separator_ids)
        return {
            "rank": int(self.spec.rank),
            "world_size": int(self.spec.world_size),
            "selected_documents": documents,
            "tokens": tokens,
            "windows": max(0, (tokens - 1) // self.spec.sequence_length) if tokens else 0,
        }

    def iter_from(self, skip_windows: int = 0, max_windows: int | None = None):
        if not isinstance(skip_windows, int) or isinstance(skip_windows, bool) or skip_windows < 0:
            raise ValueError("invalid_skip_windows")
        if max_windows is not None and (
            not isinstance(max_windows, int) or isinstance(max_windows, bool) or max_windows < 0
        ):
            raise ValueError("invalid_max_windows")
        emitted = 0
        for position, window in enumerate(self._window_stream()):
            if position < skip_windows:
                continue
            if max_windows is not None and emitted >= max_windows:
                break
            yield window
            emitted += 1

    def __iter__(self):
        return self.iter_from(0)


class StreamBatchIterator:
    """Turns a window stream into device batches and tracks exact position."""

    def __init__(self, stream: StreamingTokenWindows, *, batch_size: int,
                 context_length: int, device: str, skip_windows: int = 0,
                 max_windows: int | None = None):
        if not isinstance(batch_size, int) or isinstance(batch_size, bool) or batch_size < 1:
            raise ValueError("batch_size_must_be_positive")
        if (
            not isinstance(context_length, int)
            or isinstance(context_length, bool)
            or context_length != stream.spec.sequence_length
        ):
            raise ValueError("stream_context_length_mismatch")
        if not isinstance(skip_windows, int) or isinstance(skip_windows, bool) or skip_windows < 0:
            raise ValueError("invalid_skip_windows")
        if max_windows is not None and (
            not isinstance(max_windows, int) or isinstance(max_windows, bool) or max_windows < 0
        ):
            raise ValueError("invalid_max_windows")
        if not isinstance(device, str) or not device:
            raise ValueError("invalid_stream_device")
        self.stream = stream
        self.batch_size = batch_size
        self.context_length = context_length
        self.device = device
        self.windows_consumed = skip_windows
        self.max_windows = max_windows
        self._iterator = stream.iter_from(skip_windows, max_windows=max_windows)

    def next_batch(self, *, allow_partial=False):
        items = []
        for _ in range(self.batch_size):
            try:
                items.append(next(self._iterator))
            except StopIteration as exc:
                if not allow_partial:
                    self.windows_consumed += len(items)
                    raise ValueError("streaming_dataset_exhausted") from exc
                break
        if not items:
            raise ValueError("streaming_dataset_exhausted")
        self.windows_consumed += len(items)
        xs = torch.stack([item[0] for item in items]).to(self.device)
        ys = torch.stack([item[1] for item in items]).to(self.device)
        return xs, ys


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def resolve_stream_source(manifest_path: str, manifest: dict, split: str, tokenizer,
                          sequence_length: int, *, seed: int = 42,
                          rank: int = 0, world_size: int = 1,
                          deduplicate: bool = False) -> StreamSourceSpec:
    """Prefer hash-verified split JSONL; fall back to manifest rows.

    Split files avoid materializing the corpus text in the trainer. The inline
    fallback exists for small audited fixtures and is still window-streamed.
    """
    if split not in ("train", "validation", "test"):
        raise ValueError("invalid_split")
    base_dir = os.path.dirname(os.path.abspath(manifest_path))
    meta_path = os.path.join(base_dir, "splits.meta.json")
    tokenizer_hash = tokenizer.hash()
    manifest_hash = manifest.get("manifest_sha256") or sha256_text(stable_json(manifest))
    from .compact_manifest import COMPACT_MANIFEST_FORMAT, _open_verified_split
    if manifest.get("format") == COMPACT_MANIFEST_FORMAT:
        entry = (manifest.get("splits") or {}).get(split)
        if not entry or not entry.get("path"):
            raise ValueError(f"compact_manifest_missing_split:{split}")
        handle, path = _open_verified_split(base_dir, entry["path"], split)
        try:
            digest = hashlib.sha256()
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
            hex_digest = digest.hexdigest()
        finally:
            handle.close()
        if entry.get("sha256") != hex_digest:
            raise ValueError(f"split_file_digest_mismatch:{split}")
        return StreamSourceSpec(
            split=split, sequence_length=sequence_length, tokenizer_hash=tokenizer_hash,
            manifest_hash=manifest_hash, path=path, path_sha256=hex_digest,
            seed=seed, rank=rank, world_size=world_size, deduplicate=deduplicate,
            manifest_path=os.path.abspath(manifest_path), compact=True,
        )
    if os.path.exists(meta_path):
        with open(meta_path, "r", encoding="utf-8") as handle:
            meta = json.load(handle)
        if meta.get("manifest_sha256") != manifest_hash:
            raise ValueError("splits_meta_manifest_hash_mismatch")
        entry = (meta.get("splits") or {}).get(split)
        if not entry or not entry.get("path"):
            raise ValueError(f"splits_meta_missing_split:{split}")
        path = entry["path"]
        if not os.path.isabs(path):
            path = os.path.join(base_dir, path)
        if not os.path.exists(path):
            raise ValueError(f"split_file_missing:{split}")
        digest = _sha256_file(path)
        if entry.get("sha256") != digest:
            raise ValueError(f"split_file_digest_mismatch:{split}")
        return StreamSourceSpec(
            split=split, sequence_length=sequence_length, tokenizer_hash=tokenizer_hash,
            manifest_hash=manifest_hash, path=path, path_sha256=digest,
            seed=seed, rank=rank, world_size=world_size, deduplicate=deduplicate,
        )
    rows = manifest.get(split) or []
    if not rows:
        raise ValueError(f"corpus_split_empty:{split}")
    documents = tuple(
        CorpusDocument(
            id=row["id"], text=row["text"], source=row["source"], license=row["license"],
            provenance=row["provenance"], authorization=row["authorization"],
        )
        for row in rows
    )
    return StreamSourceSpec(
        split=split, sequence_length=sequence_length, tokenizer_hash=tokenizer_hash,
        manifest_hash=manifest_hash, documents=documents, seed=seed,
        rank=rank, world_size=world_size, deduplicate=deduplicate,
    )


def collate_batch(batch):
    xs = torch.stack([item[0] for item in batch])
    ys = torch.stack([item[1] for item in batch])
    return xs, ys


def build_dataloader(dataset, *, batch_size: int, num_workers: int = 0,
                     shuffle: bool = False, pin_memory: bool = False,
                     persistent_workers: bool = False, drop_last: bool = True) -> DataLoader:
    if batch_size < 1:
        raise ValueError("batch_size_must_be_positive")
    if num_workers < 0:
        raise ValueError("num_workers_must_not_be_negative")
    if persistent_workers and num_workers == 0:
        raise ValueError("persistent_workers_requires_workers")
    if isinstance(dataset, IterableDataset) and shuffle:
        raise ValueError("iterable_dataset_uses_internal_shuffle_buffer")
    return DataLoader(
        dataset, batch_size=batch_size, shuffle=shuffle, num_workers=num_workers,
        pin_memory=pin_memory, persistent_workers=persistent_workers,
        drop_last=drop_last, collate_fn=collate_batch,
    )


# ---------------------------------------------------------------------------
# Cache and manifests
# ---------------------------------------------------------------------------
def _atomic_write_bytes(path: str, writer) -> None:
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".atomic-data-tmp-", dir=directory)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            writer(handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except Exception:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise


def save_packed_corpus(packed: PackedCorpus, path: str) -> str:
    payload = {
        "format": "atomic-packed-corpus-v1",
        "input_ids": packed.input_ids.to(torch.int32),
        "sequence_length": packed.sequence_length,
        "tokenizer_hash": packed.tokenizer_hash,
        "document_count": packed.document_count,
        "source_manifest_hash": packed.source_manifest_hash,
    }
    _atomic_write_bytes(path, lambda handle: torch.save(payload, handle))
    return _sha256_file(path)


def load_packed_corpus(path: str, expected_sha256: str | None = None) -> PackedCorpus:
    with open(path, "rb") as handle:
        digest = hashlib.sha256()
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
        if expected_sha256 is not None and digest.hexdigest() != expected_sha256:
            raise ValueError("packed_corpus_digest_mismatch")
        handle.seek(0)
        payload = torch.load(handle, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict):
        raise ValueError("packed_corpus_payload_must_be_object")
    if payload.get("format") != "atomic-packed-corpus-v1":
        raise ValueError("unsupported_packed_corpus_format")
    input_ids = payload.get("input_ids")
    sequence_length = payload.get("sequence_length")
    document_count = payload.get("document_count")
    tokenizer_hash = payload.get("tokenizer_hash")
    source_manifest_hash = payload.get("source_manifest_hash")
    if not isinstance(input_ids, torch.Tensor) or input_ids.ndim != 1:
        raise ValueError("packed_corpus_input_ids_must_be_1d_tensor")
    if input_ids.dtype not in (torch.int32, torch.int64):
        raise ValueError("packed_corpus_input_ids_dtype_invalid")
    if (
        not isinstance(sequence_length, int)
        or isinstance(sequence_length, bool)
        or sequence_length < 2
        or input_ids.numel() < sequence_length + 1
    ):
        raise ValueError("packed_corpus_sequence_length_invalid")
    if not isinstance(document_count, int) or isinstance(document_count, bool) or document_count < 1:
        raise ValueError("packed_corpus_document_count_invalid")
    if not isinstance(tokenizer_hash, str) or not tokenizer_hash:
        raise ValueError("packed_corpus_tokenizer_hash_invalid")
    if source_manifest_hash is not None and (
        not isinstance(source_manifest_hash, str) or not source_manifest_hash
    ):
        raise ValueError("packed_corpus_source_manifest_hash_invalid")
    return PackedCorpus(
        input_ids=input_ids.to(torch.long),
        sequence_length=sequence_length,
        tokenizer_hash=tokenizer_hash,
        document_count=document_count,
        source_manifest_hash=source_manifest_hash,
    )


def build_pipeline_manifest(packed: PackedCorpus, *, split: str, code_sha: str,
                            source_manifest_hash: str | None = None,
                            dataset_name: str = "default") -> dict:
    if split not in ("train", "validation", "test"):
        raise ValueError("invalid_split")
    if not code_sha or not isinstance(code_sha, str):
        raise ValueError("code_sha_required")
    body = {
        "format": PIPELINE_MANIFEST_VERSION,
        "dataset_name": dataset_name,
        "split": split,
        "code_sha": code_sha,
        "tokenizer_hash": packed.tokenizer_hash,
        "sequence_length": packed.sequence_length,
        "num_tokens": packed.num_tokens,
        "num_sequences": packed.num_sequences,
        "document_count": packed.document_count,
        "source_manifest_hash": source_manifest_hash or packed.source_manifest_hash,
        "packed_content_sha256": packed.content_hash(),
    }
    body["manifest_sha256"] = sha256_text(stable_json(body))
    return body


def verify_pipeline_manifest(manifest: dict) -> str:
    if manifest.get("format") != PIPELINE_MANIFEST_VERSION:
        raise ValueError("unsupported_pipeline_manifest")
    expected = sha256_text(stable_json({k: v for k, v in manifest.items() if k != "manifest_sha256"}))
    if manifest.get("manifest_sha256") != expected:
        raise ValueError("pipeline_manifest_hash_mismatch")
    for field in ("code_sha", "tokenizer_hash", "split", "packed_content_sha256"):
        if not manifest.get(field):
            raise ValueError(f"pipeline_manifest_missing_{field}")
    if manifest["split"] not in ("train", "validation", "test"):
        raise ValueError("invalid_split")
    return expected


class DataRegistry:
    """Append-only registry of dataset versions.

    Adding a version never mutates or deletes previous entries. Each version
    stores the pipeline manifest path and a SHA-256 of its bytes.
    """

    def __init__(self, path: str):
        self.path = path

    def _load(self) -> dict:
        if not os.path.exists(self.path):
            return {"format": REGISTRY_VERSION, "versions": []}
        with open(self.path, "r", encoding="utf-8") as handle:
            payload = json.load(handle)
        if payload.get("format") != REGISTRY_VERSION:
            raise ValueError("unsupported_corpus_registry_format")
        if not isinstance(payload.get("versions"), list):
            raise ValueError("invalid_corpus_registry_versions")
        return payload

    def versions(self) -> list[dict]:
        return list(self._load()["versions"])

    def add_version(self, name: str, manifest_path: str, *, metadata: dict | None = None) -> dict:
        if not name or not isinstance(name, str):
            raise ValueError("dataset_version_name_required")
        with open(manifest_path, "rb") as handle:
            manifest_bytes = handle.read()
        manifest = json.loads(manifest_bytes.decode("utf-8"))
        verify_pipeline_manifest(manifest)
        payload = self._load()
        for existing in payload["versions"]:
            if existing.get("name") == name:
                raise ValueError(f"dataset_version_already_exists:{name}")
            if existing.get("manifest_sha256") == hashlib.sha256(manifest_bytes).hexdigest():
                raise ValueError("dataset_manifest_already_registered")
        entry = {
            "name": name,
            "manifest_path": os.path.abspath(manifest_path),
            "manifest_sha256": hashlib.sha256(manifest_bytes).hexdigest(),
            "split": manifest["split"],
            "num_tokens": manifest["num_tokens"],
            "tokenizer_hash": manifest["tokenizer_hash"],
            "code_sha": manifest["code_sha"],
            "metadata": metadata or {},
        }
        payload["versions"].append(entry)
        _atomic_write_bytes(self.path, lambda handle: handle.write(
            json.dumps(payload, indent=2, sort_keys=True).encode("utf-8")
        ))
        return entry

    def load_version(self, name: str) -> tuple[dict, dict]:
        for entry in self.versions():
            if entry.get("name") == name:
                with open(entry["manifest_path"], "rb") as handle:
                    data = handle.read()
                if hashlib.sha256(data).hexdigest() != entry["manifest_sha256"]:
                    raise ValueError(f"registered_manifest_digest_mismatch:{name}")
                manifest = json.loads(data.decode("utf-8"))
                verify_pipeline_manifest(manifest)
                return entry, manifest
        raise ValueError(f"dataset_version_not_found:{name}")


def pipeline_summary(config: DataPipelineConfig | None = None) -> dict:
    config = config or DataPipelineConfig()
    config.validate()
    return {
        "format": "atomic-data-pipeline-summary-v1",
        "config": asdict(config),
        "features": {
            "streaming_jsonl": True,
            "quality_filter": True,
            "exact_dedup": True,
            "near_dedup": True,
            "sequence_packing": True,
            "multi_worker_dataloader": True,
            "rank_sharding": True,
            "append_only_registry": True,
            "cache_with_sha256": True,
        },
        "limitations": [
            "No dataset download is implemented; callers supply authorized local files.",
            "Near-duplicate preprocessing is approximate and uses a bounded candidate window.",
            "StreamingPackedDataset requires deduplicate_documents preprocessing for corpus-wide deduplication.",
            "Split contamination must be enforced by the corpus manifest before packing.",
        ],
    }
