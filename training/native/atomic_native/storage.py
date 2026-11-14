"""Storage abstraction for corpus pipeline artifacts.

All pipeline writes go through this interface so paths can be relocated to
local, mounted, or external storage without changing processing logic.
"""
from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Iterator, TextIO


@dataclass(frozen=True)
class StorageLocation:
    root: str

    def resolve(self, relative: str = "") -> str:
        base = os.path.abspath(self.root)
        if not relative:
            return base
        normalized = os.path.normpath(relative)
        if normalized.startswith("..") or os.path.isabs(normalized):
            raise ValueError("storage_path_must_not_escape_root")
        return os.path.join(base, normalized)


class ArtifactStorage:
    """Filesystem-backed artifact storage with atomic writes and relocation."""

    def __init__(self, root: str):
        self.location = StorageLocation(root=os.path.abspath(root))

    @property
    def root(self) -> str:
        return self.location.root

    def path(self, relative: str = "") -> str:
        return self.location.resolve(relative)

    def ensure_dir(self, relative: str = "") -> str:
        path = self.path(relative)
        os.makedirs(path, exist_ok=True)
        return path

    def exists(self, relative: str) -> bool:
        return os.path.exists(self.path(relative))

    def read_text(self, relative: str) -> str:
        with open(self.path(relative), "r", encoding="utf-8") as handle:
            return handle.read()

    def read_json(self, relative: str):
        with open(self.path(relative), "r", encoding="utf-8") as handle:
            return json.load(handle)

    def open_text(self, relative: str, mode: str = "r") -> TextIO:
        path = self.path(relative)
        if any(flag in mode for flag in ("w", "a", "x", "+")):
            os.makedirs(os.path.dirname(path) or self.root, exist_ok=True)
        return open(path, mode, encoding="utf-8")

    def open_binary(self, relative: str, mode: str = "rb") -> BinaryIO:
        path = self.path(relative)
        if any(flag in mode for flag in ("w", "a", "x", "+")):
            os.makedirs(os.path.dirname(path) or self.root, exist_ok=True)
        return open(path, mode)

    def atomic_write_text(self, relative: str, text: str) -> str:
        path = self.path(relative)
        directory = os.path.dirname(path) or self.root
        os.makedirs(directory, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(prefix=".atomic-", suffix=".tmp", dir=directory)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                handle.write(text)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        finally:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass
        return path

    def atomic_write_json(self, relative: str, payload) -> str:
        return self.atomic_write_text(
            relative,
            json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        )

    def relocate_manifest_paths(self, manifest: dict, *, manifest_dir: str | None = None) -> dict:
        """Return a view with absolute split paths resolved from manifest location."""
        base = os.path.abspath(manifest_dir or self.root)
        out = json.loads(json.dumps(manifest))
        splits = out.get("splits") or {}
        for entry in splits.values():
            if isinstance(entry, dict) and isinstance(entry.get("path"), str):
                relative = entry["path"]
                normalized = os.path.normpath(relative)
                if normalized.startswith("..") or os.path.isabs(normalized):
                    raise ValueError("storage_path_must_not_escape_root")
                entry["resolved_path"] = os.path.join(base, normalized)
        return out

    def list_jsonl(self, relative_dir: str = "") -> Iterator[str]:
        directory = self.path(relative_dir)
        if not os.path.isdir(directory):
            return iter(())
        names = sorted(name for name in os.listdir(directory) if name.endswith(".jsonl"))
        return iter(os.path.join(directory, name) for name in names)
