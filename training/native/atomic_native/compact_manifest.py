"""Compact, text-free corpus manifests with progressive verification.

The compact format stores only split file paths, sizes, record counts and
cryptographic hashes. Corpus text is read one JSONL record at a time; duplicate
detection uses a temporary on-disk SQLite index so memory does not grow with the
corpus. This module must never build a list of all records or all texts.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import sqlite3
import tempfile
from typing import Iterator

from .config import sha256_text, stable_json
from .corpus import normalize_text, validate_corpus_metadata

COMPACT_MANIFEST_FORMAT = "atomic-compact-corpus-manifest-v2"
COMPACT_FORMAT_VERSION = 2
SPLITS = ("train", "validation", "test")
REQUIRED_FIELDS = ("id", "text", "source", "license", "provenance", "authorization")


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _validate_split_config(split) -> tuple[float, float, float]:
    if (
        len(split) != 3
        or any(
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
            or value < 0
            for value in split
        )
        or round(sum(split), 6) != 1.0
    ):
        raise ValueError("split_must_contain_three_non_negative_values_summing_to_1")
    if split[0] <= 0 or split[1] <= 0:
        raise ValueError("compact_manifest_requires_non_empty_train_and_validation")
    return tuple(float(value) for value in split)  # type: ignore[return-value]


def _resolve_base_dir(base_dir: str) -> str:
    try:
        return os.path.realpath(base_dir, strict=True)
    except (OSError, RuntimeError) as exc:
        raise ValueError("compact_split_path_unresolvable") from exc


def _normalized_relative_split_path(relative: str) -> str:
    if not isinstance(relative, str) or not relative or os.path.isabs(relative):
        raise ValueError("compact_split_path_must_be_relative")
    normalized = os.path.normpath(relative)
    if normalized.startswith("..") or os.path.isabs(normalized):
        raise ValueError("compact_split_path_must_not_escape_manifest_directory")
    return normalized


def _assert_path_inside_base(base_real: str, target_real: str) -> None:
    try:
        inside = os.path.commonpath((base_real, target_real)) == base_real
    except ValueError as exc:
        raise ValueError("compact_split_path_must_not_escape_manifest_directory") from exc
    if not inside:
        raise ValueError("compact_split_path_must_not_escape_manifest_directory")


def _safe_split_path(base_dir: str, relative: str) -> str:
    """Resolve a manifest split path and return its canonical in-base target.

    Lexical checks reject absolute and parent-traversing paths. The resolved
    path must still exist, follow no broken links, and remain inside the real
    manifest directory after all symlinks are resolved. Callers that later open
    the file should prefer ``_open_verified_split`` to avoid TOCTOU windows.
    """
    normalized = _normalized_relative_split_path(relative)
    base_real = _resolve_base_dir(base_dir)
    try:
        target_real = os.path.realpath(os.path.join(base_real, normalized), strict=True)
    except (OSError, RuntimeError) as exc:
        raise ValueError("compact_split_path_unresolvable") from exc
    _assert_path_inside_base(base_real, target_real)
    if not os.path.isfile(target_real):
        raise ValueError("compact_split_path_must_reference_file")
    return target_real


def _open_verified_split(base_dir: str, relative: str, split: str):
    """Open a split file and verify the opened descriptor remains in base_dir.

    The path is normalized and pre-checked to stay inside the resolved manifest
    directory. The opened descriptor is verified to be a regular file. On
    platforms exposing ``/proc/self/fd`` the real path of the opened descriptor
    is required to remain inside the resolved manifest directory, narrowing
    validation/open TOCTOU even if an internal path component is swapped after
    validation. Callers must consume the returned file object instead of
    reopening by path.
    """
    normalized = _normalized_relative_split_path(relative)
    base_real = _resolve_base_dir(base_dir)
    candidate = os.path.join(base_real, normalized)
    try:
        target_real = os.path.realpath(candidate, strict=True)
    except (OSError, RuntimeError) as exc:
        raise ValueError("compact_split_path_unresolvable") from exc
    _assert_path_inside_base(base_real, target_real)
    try:
        fd = os.open(candidate, os.O_RDONLY)
    except FileNotFoundError as exc:
        raise ValueError(f"compact_split_file_missing:{split}") from exc
    except (OSError, RuntimeError) as exc:
        raise ValueError("compact_split_path_unresolvable") from exc
    try:
        handle = os.fdopen(fd, "rb")
    except Exception:
        os.close(fd)
        raise
    try:
        import stat
        st = os.fstat(handle.fileno())
        if not stat.S_ISREG(st.st_mode):
            raise ValueError("compact_split_path_must_reference_file")
        fd_path = f"/proc/self/fd/{handle.fileno()}"
        if os.path.exists(fd_path):
            try:
                opened_real = os.path.realpath(fd_path, strict=True)
            except (OSError, RuntimeError) as exc:
                raise ValueError("compact_split_path_unresolvable") from exc
            _assert_path_inside_base(base_real, opened_real)
        else:
            # Fallback when descriptor path introspection is unavailable: rely on
            # normalized/realpath containment checks performed before opening.
            pass
        return handle, target_real
    except Exception:
        handle.close()
        raise


def _manifest_digest(body: dict) -> str:
    return sha256_text(stable_json(body))


def load_compact_manifest(path: str) -> dict:
    """Load and structurally validate a compact manifest without corpus text."""
    with open(path, "r", encoding="utf-8") as handle:
        manifest = json.load(handle)
    if not isinstance(manifest, dict) or manifest.get("format") != COMPACT_MANIFEST_FORMAT:
        raise ValueError("not_a_compact_corpus_manifest")
    _validate_compact_structure(manifest)
    expected = _manifest_digest({key: value for key, value in manifest.items() if key != "manifest_sha256"})
    if manifest.get("manifest_sha256") != expected:
        raise ValueError("compact_manifest_hash_mismatch")
    return manifest


def _validate_compact_structure(manifest: dict) -> None:
    if manifest.get("format") != COMPACT_MANIFEST_FORMAT:
        raise ValueError("unsupported_compact_manifest")
    if manifest.get("format_version") != COMPACT_FORMAT_VERSION:
        raise ValueError("unsupported_compact_manifest_version")
    dataset = manifest.get("dataset")
    if not isinstance(dataset, dict):
        raise ValueError("compact_dataset_metadata_required")
    input_digest = dataset.get("input_sha256")
    if (
        not isinstance(input_digest, str)
        or len(input_digest) != 64
        or any(character not in "0123456789abcdef" for character in input_digest)
    ):
        raise ValueError("compact_input_sha256_invalid")
    if not isinstance(manifest.get("provenance"), dict):
        raise ValueError("compact_provenance_required")
    if manifest.get("tokenizer") is not None and not isinstance(manifest.get("tokenizer"), dict):
        raise ValueError("compact_tokenizer_config_must_be_object_or_null")
    if not isinstance(manifest.get("seed"), int) or isinstance(manifest.get("seed"), bool):
        raise ValueError("compact_seed_must_be_integer")
    try:
        _validate_split_config(tuple(manifest.get("split_ratios", ())))
    except (TypeError, ValueError) as exc:
        raise ValueError("compact_split_ratios_invalid") from exc
    splits = manifest.get("splits")
    if not isinstance(splits, dict) or set(splits) != set(SPLITS):
        raise ValueError("compact_splits_must_contain_train_validation_test")
    total_records = 0
    total_bytes = 0
    for split in SPLITS:
        entry = splits[split]
        if not isinstance(entry, dict):
            raise ValueError(f"compact_split_metadata_required:{split}")
        if not isinstance(entry.get("path"), str) or not entry["path"]:
            raise ValueError(f"compact_split_path_required:{split}")
        split_digest = entry.get("sha256")
        if (
            not isinstance(split_digest, str)
            or len(split_digest) != 64
            or any(character not in "0123456789abcdef" for character in split_digest)
        ):
            raise ValueError(f"compact_split_sha256_invalid:{split}")
        for field in ("records", "bytes"):
            value = entry.get(field)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                raise ValueError(f"compact_split_{field}_invalid:{split}")
        total_records += entry["records"]
        total_bytes += entry["bytes"]
    counts = manifest.get("counts")
    if not isinstance(counts, dict):
        raise ValueError("compact_counts_required")
    for field in ("input", "cleaned", "train", "validation", "test"):
        value = counts.get(field)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise ValueError(f"invalid_compact_count:{field}")
    if counts["cleaned"] != total_records:
        raise ValueError("compact_cleaned_count_mismatch")
    for split in SPLITS:
        if counts[split] != splits[split]["records"]:
            raise ValueError(f"compact_split_count_mismatch:{split}")
    if counts["train"] + counts["validation"] + counts["test"] != counts["cleaned"]:
        raise ValueError("compact_split_counts_do_not_sum_to_cleaned")
    # input is raw accepted records before dedup/quality/filtering may reduce; allow >=0
    if counts["input"] < 0:
        raise ValueError("compact_input_count_invalid")
    if counts["train"] < 1 or counts["validation"] < 1:
        raise ValueError("compact_train_and_validation_must_be_non_empty")
    manifest_digest = manifest.get("manifest_sha256")
    if (
        not isinstance(manifest_digest, str)
        or len(manifest_digest) != 64
        or any(character not in "0123456789abcdef" for character in manifest_digest)
    ):
        raise ValueError("compact_manifest_sha256_invalid")


def save_compact_manifest(manifest: dict, path: str) -> str:
    body = {key: value for key, value in manifest.items() if key != "manifest_sha256"}
    manifest["manifest_sha256"] = _manifest_digest(body)
    _validate_compact_structure(manifest)
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".compact-manifest-", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        try:
            directory_fd = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
        except OSError:
            # Directory fsync is not available on every supported platform.
            pass
    except Exception:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise
    return manifest["manifest_sha256"]


def _assign_split(key: str, split: tuple[float, float, float], seed: int) -> str:
    position = int(sha256_text(f"{seed}:{key}")[:16], 16) / float(0xFFFFFFFFFFFFFFFF)
    if position < split[0]:
        return "train"
    if position < split[0] + split[1]:
        return "validation"
    return "test"


def _record_from_line(raw: bytes, line_number: int, defaults: dict) -> dict:
    try:
        line = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"invalid_jsonl_utf8:{line_number}") from exc
    if not line.strip():
        raise ValueError(f"blank_jsonl_line:{line_number}")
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
    group_id = None
    if "group_id" in merged:
        if not isinstance(merged["group_id"], str):
            raise ValueError(f"corpus_group_id_must_be_non_empty_string:{line_number}")
        group_id = merged["group_id"].strip()
        if not group_id:
            raise ValueError(f"corpus_group_id_must_be_non_empty_string:{line_number}")
    text = normalize_text(merged["text"])
    if len(text) < 4:
        return {}
    row = {
        "id": merged["id"], "text": text, "source": merged["source"],
        "license": merged["license"], "provenance": merged["provenance"],
        "authorization": merged["authorization"], "sha256": sha256_text(text),
        "_declared_sha256": merged.get("sha256"),
    }
    if group_id is not None:
        row["group_id"] = group_id
    if "domain" in merged:
        if not isinstance(merged["domain"], str) or not merged["domain"].strip():
            raise ValueError(f"corpus_domain_must_be_non_empty_string:{line_number}")
        row["domain"] = merged["domain"].strip()
    # Preserve immutable source-lineage bindings in compact records so the
    # registry gate can verify the exact approved source, version and snapshot
    # after ingestion and again before tokenizer/training consumption.
    for field in ("source_id", "source_version", "snapshot_sha256"):
        if field in merged:
            value = merged[field]
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"corpus_{field}_must_be_non_empty_string:{line_number}")
            row[field] = value.strip()
    if "_split_override" in merged:
        override = merged["_split_override"]
        if override != "test_to_validation":
            raise ValueError(f"corpus_split_override_invalid:{line_number}")
        row["_split_override"] = override
    return row


def _dedup_database(path: str) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.execute("PRAGMA journal_mode=OFF")
    connection.execute("PRAGMA synchronous=OFF")
    connection.execute("PRAGMA temp_store=FILE")
    connection.execute("PRAGMA cache_size=-2048")
    connection.execute("CREATE TABLE seen (kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, value))")
    return connection


def _remember(connection: sqlite3.Connection, kind: str, value: str, line_number: int) -> None:
    try:
        connection.execute("INSERT INTO seen (kind, value) VALUES (?, ?)", (kind, value))
    except sqlite3.IntegrityError as exc:
        if kind == "id":
            raise ValueError(f"duplicate_corpus_document_id:{value}") from exc
        raise ValueError(f"duplicate_corpus_document_text:{value}") from exc


def ingest_jsonl_compact(path: str, out_dir: str, *, seed: int = 42,
                         split: tuple[float, float, float] = (0.8, 0.1, 0.1),
                         defaults: dict | None = None,
                         tokenizer_config: dict | None = None,
                         dataset_name: str | None = None) -> dict:
    """Stream an authorized JSONL into compact split files and a text-free manifest."""
    split = _validate_split_config(split)
    if not isinstance(seed, int) or isinstance(seed, bool):
        raise ValueError("compact_seed_must_be_integer")
    defaults = defaults or {}
    os.makedirs(out_dir, exist_ok=True)
    temporary_paths = {name: os.path.join(out_dir, f".{name}.jsonl.tmp-{os.getpid()}") for name in SPLITS}
    handles = {name: open(path_, "wb") for name, path_ in temporary_paths.items()}
    hashes = {name: hashlib.sha256() for name in SPLITS}
    counts = {name: 0 for name in SPLITS}
    byte_counts = {name: 0 for name in SPLITS}
    input_records = 0
    input_digest = hashlib.sha256()
    cleaned_records = 0
    dedup_path = os.path.join(out_dir, f".compact-dedup-{os.getpid()}.sqlite3")
    connection = _dedup_database(dedup_path)
    try:
        with open(path, "rb") as source:
            for line_number, raw in enumerate(source, start=1):
                input_digest.update(raw)
                if not raw.strip():
                    continue
                input_records += 1
                row = _record_from_line(raw, line_number, defaults)
                if not row:
                    continue
                row.pop("_declared_sha256", None)
                _remember(connection, "id", row["id"], line_number)
                _remember(connection, "text", row["sha256"], line_number)
                target = _assign_split(row.get("group_id", row["id"]), split, seed)
                payload = (json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
                handles[target].write(payload)
                hashes[target].update(payload)
                counts[target] += 1
                byte_counts[target] += len(payload)
                cleaned_records += 1
        for handle in handles.values():
            handle.flush()
            os.fsync(handle.fileno())
    finally:
        for handle in handles.values():
            handle.close()
        connection.close()
        try:
            os.unlink(dedup_path)
        except FileNotFoundError:
            pass
    try:
        if counts["train"] < 1 or counts["validation"] < 1:
            raise ValueError("compact_split_empty_after_hash_assignment")
        entries = {}
        for name in SPLITS:
            final_path = os.path.join(out_dir, f"{name}.jsonl")
            os.replace(temporary_paths[name], final_path)
            entries[name] = {
                "path": os.path.basename(final_path),
                "sha256": hashes[name].hexdigest(),
                "records": counts[name],
                "bytes": byte_counts[name],
            }
        manifest = {
            "format": COMPACT_MANIFEST_FORMAT,
            "format_version": COMPACT_FORMAT_VERSION,
            "seed": seed,
            "split_ratios": list(split),
            "dataset": {
                "name": dataset_name or os.path.basename(path),
                "input_sha256": input_digest.hexdigest(),
            },
            "provenance": {
                "input_path": os.path.basename(path),
                "ingest_tool": "atomic-native-dataset",
                "split_policy": "sha256-seeded-group-id-or-document-id-threshold",
                "duplicate_policy": "reject-exact-id-and-text",
                "defaults_keys": sorted(defaults),
            },
            "tokenizer": tokenizer_config,
            "splits": entries,
            "counts": {
                "input": input_records,
                "cleaned": cleaned_records,
                "train": counts["train"],
                "validation": counts["validation"],
                "test": counts["test"],
            },
        }
        manifest_path = os.path.join(out_dir, "manifest.json")
        digest = save_compact_manifest(manifest, manifest_path)
        return {
            "manifest": manifest,
            "manifest_path": manifest_path,
            "counts": manifest["counts"],
            "manifest_sha256": digest,
            "manifest_format": COMPACT_MANIFEST_FORMAT,
        }
    finally:
        for temporary in temporary_paths.values():
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass


def _scan_split(manifest: dict, split: str, base_dir: str,
                connection: sqlite3.Connection) -> dict:
    entry = manifest["splits"][split]
    handle, path = _open_verified_split(base_dir, entry["path"], split)
    digest = hashlib.sha256()
    records = 0
    byte_count = 0
    with handle:
        for line_number, raw in enumerate(handle, start=1):
            if not raw.strip():
                raise ValueError(f"blank_jsonl_line:{split}:{line_number}")
            digest.update(raw)
            byte_count += len(raw)
            row = _record_from_line(raw, line_number, {})
            if not row:
                raise ValueError(f"compact_record_too_short:{split}:{line_number}")
            record_id = row["id"]
            declared = row.pop("_declared_sha256", None)
            if not declared or declared != row["sha256"]:
                raise ValueError(f"corpus_record_hash_mismatch:{record_id}")
            _remember(connection, "id", record_id, line_number)
            _remember(connection, "text", row["sha256"], line_number)
            expected_split = _assign_split(row.get("group_id", record_id), tuple(manifest["split_ratios"]), manifest["seed"])
            split_override = row.get("_split_override")
            if split_override is None:
                if expected_split != split:
                    raise ValueError(f"compact_record_assigned_to_wrong_split:{split}:{record_id}")
            elif not (
                split_override == "test_to_validation"
                and expected_split == "test"
                and split == "validation"
            ):
                raise ValueError(f"compact_record_split_override_invalid:{split}:{record_id}")
            records += 1
    if digest.hexdigest() != entry["sha256"]:
        raise ValueError(f"compact_split_digest_mismatch:{split}")
    if records != entry["records"]:
        raise ValueError(f"compact_split_record_count_mismatch:{split}")
    if byte_count != entry["bytes"]:
        raise ValueError(f"compact_split_byte_count_mismatch:{split}")
    return {"path": path, "sha256": digest.hexdigest(), "records": records, "bytes": byte_count}


def verify_compact_manifest(manifest_path: str) -> dict:
    """Progressively verify every split without retaining corpus text in memory.

    Duplicate IDs and exact document hashes are checked within and across all
    splits through a temporary SQLite index. Only one JSONL line is held at a
    time in Python memory; the SQLite cache is bounded to 2 MiB and spilled to
    disk.
    """
    manifest = load_compact_manifest(manifest_path)
    base_dir = os.path.dirname(os.path.abspath(manifest_path))
    work_dir = tempfile.mkdtemp(prefix="atomic-compact-verify-")
    dedup_path = os.path.join(work_dir, "dedup.sqlite3")
    connection = _dedup_database(dedup_path)
    try:
        reports = {}
        for split in SPLITS:
            reports[split] = _scan_split(manifest, split, base_dir, connection)
        page_count = int(connection.execute("PRAGMA page_count").fetchone()[0])
        page_size = int(connection.execute("PRAGMA page_size").fetchone()[0])
        sqlite_index_bytes = page_count * page_size
    finally:
        connection.close()
        for name in ("dedup.sqlite3", "dedup.sqlite3-journal", "dedup.sqlite3-wal", "dedup.sqlite3-shm"):
            try:
                os.unlink(os.path.join(work_dir, name))
            except FileNotFoundError:
                pass
        try:
            os.rmdir(work_dir)
        except OSError:
            pass
    return {
        "ok": True,
        "format": COMPACT_MANIFEST_FORMAT,
        "manifest_sha256": manifest["manifest_sha256"],
        "counts": dict(manifest["counts"]),
        "splits": reports,
        "verification": {
            "mode": "progressive-jsonl",
            "memory": "one-record-plus-bounded-sqlite-index",
            "duplicate_detection": "sqlite-disk-index",
            "peak_retained_documents": 1,
            "sqlite_index_bytes": int(sqlite_index_bytes),
            "sqlite_page_count": int(page_count),
            "sqlite_page_size": int(page_size),
        },
    }


def iter_compact_split(manifest_path: str, split: str) -> Iterator[dict]:
    """Yield one record at a time and verify the manifest-declared split digest.

    Records are validated structurally as they stream. File bytes, record count
    and SHA-256 are checked against the manifest after the final line so a file
    swapped or modified after a previous verification phase is rejected before
    the iterator completes successfully.
    """
    if split not in SPLITS:
        raise ValueError("invalid_split")
    manifest = load_compact_manifest(manifest_path)
    base_dir = os.path.dirname(os.path.abspath(manifest_path))
    entry = manifest["splits"][split]
    handle, _path = _open_verified_split(base_dir, entry["path"], split)
    digest = hashlib.sha256()
    records = 0
    byte_count = 0
    # Snapshot the opened file to a disk-backed temporary stream and validate
    # the complete snapshot before exposing its first record to a consumer.
    # This prevents partial consumers (e.g. bounded training epochs) from using
    # a prefix whose full split digest has not yet been checked.
    with handle, tempfile.TemporaryFile(mode="w+b") as verified:
        for raw in handle:
            digest.update(raw)
            byte_count += len(raw)
            verified.write(raw)
            records += 1
        if digest.hexdigest() != entry["sha256"]:
            raise ValueError(f"compact_split_digest_mismatch:{split}")
        if records != entry["records"]:
            raise ValueError(f"compact_split_record_count_mismatch:{split}")
        if byte_count != entry["bytes"]:
            raise ValueError(f"compact_split_byte_count_mismatch:{split}")
        verified.seek(0)
        for line_number, raw in enumerate(verified, start=1):
            row = _record_from_line(raw, line_number, {})
            if not row:
                raise ValueError(f"compact_record_too_short:{split}:{line_number}")
            record_id = row["id"]
            declared = row.pop("_declared_sha256", None)
            if not declared or declared != row["sha256"]:
                raise ValueError(f"corpus_record_hash_mismatch:{record_id}")
            yield row


def is_compact_manifest(path: str) -> bool:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            head = handle.read(65536)
        return head.startswith("{") and COMPACT_MANIFEST_FORMAT in head
    except (OSError, UnicodeDecodeError):
        return False
