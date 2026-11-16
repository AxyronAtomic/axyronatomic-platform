#!/usr/bin/env python3
"""
Build normalized JSONL from approved-snapshot tarballs (Python Docs, Rust Book, Go Docs, MITRE ATT&CK STIX).

- Does NOT train, does NOT evaluate, does NOT modify tokenizer, does NOT publish.
- Reads only local tar.gz files listed in data/domain/snapshots/MANIFEST_PINS_CANDIDATAS_2026-11-15.json by default.
- Output is a JSONL file per source (or a single merged file) following docs/model-native/CORPUS_ADAPTERS_JSONL_SCHEME_2026-11-15.md.

Usage (from repo root):
  PYTHONPATH=training/native python3 training/native/scripts/build_candidate_jsonl_from_snapshots.py --out-dir /tmp/axyron_candidate_jsonl
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import tarfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MANIFEST = REPO_ROOT / "data" / "domain" / "snapshots" / "MANIFEST_PINS_CANDIDATAS_2026-11-15.json"
SNAPSHOTS_DIR = REPO_ROOT / "data" / "domain" / "snapshots"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _read_text_member(tf: tarfile.TarFile, name: str, max_bytes: int = 5_000_000) -> str | None:
    try:
        m = tf.getmember(name)
    except KeyError:
        return None
    if not m.isfile() or m.size > max_bytes:
        return None
    f = tf.extractfile(m)
    if f is None:
        return None
    raw = f.read()
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("utf-8", errors="replace")


def _iter_tar_text_files(tar_path: Path) -> Iterator[tuple[str, str]]:
    with tarfile.open(tar_path, "r:gz") as tf:
        for m in tf.getmembers():
            if not m.isfile():
                continue
            if m.size > 5_000_000:
                continue
            name = m.name
            low = name.lower()
            if not any(low.endswith(ext) for ext in (".rst", ".txt", ".md", ".markdown", ".py", ".go", ".html", ".htm", ".json")):
                # still allow JSON for STIX and some docs; also allow license files
                if Path(low).name in ("license", "license.txt", "license.md", "copying", "copyright"):
                    pass
                else:
                    continue
            f = tf.extractfile(m)
            if f is None:
                continue
            try:
                data = f.read()
            except Exception:
                continue
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError:
                text = data.decode("utf-8", errors="replace")
            yield (name, text)


def _chunk_text(text: str, max_chars: int = 12000) -> list[str]:
    if len(text) <= max_chars:
        return [text]
    chunks: list[str] = []
    # split by double newline paragraphs when possible
    parts = re.split(r"\n{2,}", text)
    buf = ""
    for p in parts:
        if len(buf) + len(p) + 2 <= max_chars:
            buf = (buf + "\n\n" + p) if buf else p
        else:
            if buf:
                chunks.append(buf)
            if len(p) > max_chars:
                # hard split
                for i in range(0, len(p), max_chars):
                    chunks.append(p[i : i + max_chars])
                buf = ""
            else:
                buf = p
    if buf:
        chunks.append(buf)
    return chunks or [text[:max_chars]]


def build_python_docs(tar_path: Path, meta: dict[str, Any], out_path: Path) -> dict[str, Any]:
    records = []
    count_files = 0
    with tarfile.open(tar_path, "r:gz") as tf:
        for m in tf.getmembers():
            if not m.isfile():
                continue
            name = m.name
            # focus on Doc tree inside archive (varies by how archived: could be "Doc/..." or "cpython-.../Doc/...")
            low = name.lower()
            if "/doc/" not in low.replace("\\", "/") and not low.endswith("/doc") and "doc/" not in low:
                # try to include only under any .../Doc or top-level Doc-like paths that came from archive of Doc subtree
                pass
            if not any(low.endswith(ext) for ext in (".rst", ".txt", ".md")):
                continue
            if m.size > 2_000_000:
                continue
            f = tf.extractfile(m)
            if not f:
                continue
            try:
                text = f.read().decode("utf-8", errors="replace")
            except Exception:
                continue
            if len(text.strip()) < 20:
                continue
            count_files += 1
            group = "/".join(Path(name).parts[-3:]) if len(Path(name).parts) >= 3 else name
            for i, chunk in enumerate(_chunk_text(text)):
                rec = {
                    "id": f"py-doc:{hashlib.sha256(name.encode()).hexdigest()[:16]}:chunk:{i}",
                    "text": chunk,
                    "source": "Python Documentation (CPython)",
                    "source_id": "python-docs-examples",
                    "license": meta.get("license", "PSF-2.0 OR 0BSD (verify per file)"),
                    "provenance": f"repo:{meta['repo']}@{meta['immutable_revision']};archive:{meta['snapshot_file']}:{name};chunk={i}",
                    "authorization": "owner-approval:2026-11-15:python-docs-examples",
                    "domain": "software_engineering",
                    "group_id": f"py-doc:{group}",
                    "source_version": meta["immutable_revision"],
                    "snapshot_sha256": meta["snapshot_sha256"],
                    "lang": "en",
                    "kind": Path(name).suffix.lstrip(".") or "text",
                }
                records.append(rec)
    with out_path.open("w", encoding="utf-8") as fo:
        for r in records:
            fo.write(json.dumps(r, ensure_ascii=False) + "\n")
    return {"source_id": "python-docs-examples", "files_scanned": count_files, "records": len(records), "output": str(out_path)}


def build_rust_book(tar_path: Path, meta: dict[str, Any], out_path: Path) -> dict[str, Any]:
    records = []
    count_files = 0
    with tarfile.open(tar_path, "r:gz") as tf:
        for m in tf.getmembers():
            if not m.isfile():
                continue
            name = m.name
            low = name.lower()
            # include src md and SUMMARY, LICENSE/COPYRIGHT for traceability as small records
            if low.endswith(".md") or Path(low).name in ("summary.md", "license-apache", "license-mit", "copyright"):
                pass
            else:
                continue
            if m.size > 3_000_000:
                continue
            f = tf.extractfile(m)
            if not f:
                continue
            try:
                text = f.read().decode("utf-8", errors="replace")
            except Exception:
                continue
            if len(text.strip()) < 10:
                continue
            count_files += 1
            group = "/".join(Path(name).parts[-2:]) if len(Path(name).parts) >= 2 else name
            for i, chunk in enumerate(_chunk_text(text)):
                rec = {
                    "id": f"rust-book:{hashlib.sha256(name.encode()).hexdigest()[:16]}:chunk:{i}",
                    "text": chunk,
                    "source": "The Rust Programming Language (book)",
                    "source_id": "rust-book-official",
                    "license": meta.get("license", "MIT OR Apache-2.0"),
                    "provenance": f"repo:{meta['repo']}@{meta.get('ref_note','')};archive:{meta['snapshot_file']}:{name};chunk={i}",
                    "authorization": "owner-approval:2026-11-15:rust-book-official",
                    "domain": "software_engineering",
                    "group_id": f"rust-book:{group}",
                    "source_version": meta.get("immutable_revision", ""),
                    "snapshot_sha256": meta["snapshot_sha256"],
                    "lang": "en",
                    "kind": "markdown" if name.endswith(".md") else "license",
                }
                records.append(rec)
    with out_path.open("w", encoding="utf-8") as fo:
        for r in records:
            fo.write(json.dumps(r, ensure_ascii=False) + "\n")
    return {"source_id": "rust-book-official", "files_scanned": count_files, "records": len(records), "output": str(out_path)}


def build_go_docs(tar_path: Path, meta: dict[str, Any], out_path: Path) -> dict[str, Any]:
    records = []
    count_files = 0
    with tarfile.open(tar_path, "r:gz") as tf:
        for m in tf.getmembers():
            if not m.isfile():
                continue
            name = m.name
            low = name.lower()
            if not any(low.endswith(ext) for ext in (".md", ".html", ".htm", ".txt", ".go")):
                continue
            if m.size > 3_000_000:
                continue
            f = tf.extractfile(m)
            if not f:
                continue
            try:
                text = f.read().decode("utf-8", errors="replace")
            except Exception:
                continue
            if len(text.strip()) < 15:
                continue
            count_files += 1
            group = "/".join(Path(name).parts[-3:]) if len(Path(name).parts) >= 3 else name
            kind = Path(name).suffix.lstrip(".") or "text"
            for i, chunk in enumerate(_chunk_text(text)):
                rec = {
                    "id": f"go-doc:{hashlib.sha256(name.encode()).hexdigest()[:16]}:chunk:{i}",
                    "text": chunk,
                    "source": "Go Documentation (golang/go doc tree)",
                    "source_id": "go-official-docs-examples",
                    "license": meta.get("license", "CC-BY-4.0 (prose) AND BSD-style (code) per go.dev/copyright"),
                    "provenance": f"repo:{meta['repo']}@{meta['immutable_revision']};archive:{meta['snapshot_file']}:{name};chunk={i}",
                    "authorization": "owner-approval:2026-11-15:go-official-docs-examples",
                    "domain": "software_engineering",
                    "group_id": f"go-doc:{group}",
                    "source_version": meta["immutable_revision"],
                    "snapshot_sha256": meta["snapshot_sha256"],
                    "lang": "en",
                    "kind": kind,
                }
                records.append(rec)
    with out_path.open("w", encoding="utf-8") as fo:
        for r in records:
            fo.write(json.dumps(r, ensure_ascii=False) + "\n")
    return {"source_id": "go-official-docs-examples", "files_scanned": count_files, "records": len(records), "output": str(out_path)}


def _stix_text(obj: dict[str, Any]) -> str:
    parts: list[str] = []
    parts.append(f"STIX type: {obj.get('type')}")
    parts.append(f"id: {obj.get('id')}")
    if obj.get("name"):
        parts.append(f"name: {obj.get('name')}")
    if obj.get("description"):
        parts.append(f"description:\n{obj.get('description')}")
    if obj.get("relationship_type"):
        parts.append(f"relationship_type: {obj.get('relationship_type')}")
    if obj.get("source_ref"):
        parts.append(f"source_ref: {obj.get('source_ref')}")
    if obj.get("target_ref"):
        parts.append(f"target_ref: {obj.get('target_ref')}")
    if obj.get("kill_chain_phases"):
        parts.append("kill_chain_phases:\n" + json.dumps(obj.get("kill_chain_phases"), ensure_ascii=False, indent=2))
    if obj.get("external_references"):
        parts.append("external_references:\n" + json.dumps(obj.get("external_references"), ensure_ascii=False, indent=2))
    xmitre = {k: v for k, v in obj.items() if k.startswith("x_mitre_")}
    if xmitre:
        parts.append("x_mitre fields:\n" + json.dumps(xmitre, ensure_ascii=False, indent=2))
    for k in ("created", "modified", "revoked", "lang", "created_by_ref", "object_marking_refs", "labels", "aliases", "x_mitre_platforms", "x_mitre_is_subtechnique", "x_mitre_detection", "x_mitre_version"):
        if k in obj and obj[k] not in (None, "", [], {}):
            parts.append(f"{k}: {json.dumps(obj[k], ensure_ascii=False) if not isinstance(obj[k], str) else obj[k]}")
    parts.append("\n--- raw_stix_json ---\n" + json.dumps(obj, ensure_ascii=False, indent=2))
    return "\n\n".join(parts)


def build_mitre_stix(tar_path: Path, meta: dict[str, Any], out_path: Path) -> dict[str, Any]:
    records = []
    count_files = 0
    with tarfile.open(tar_path, "r:gz") as tf:
        for m in tf.getmembers():
            if not m.isfile():
                continue
            name = m.name
            if not name.lower().endswith(".json"):
                continue
            if "test" in name.lower() and "fixture" in name.lower():
                pass
            if m.size > 20_000_000:
                continue
            f = tf.extractfile(m)
            if not f:
                continue
            try:
                raw = f.read().decode("utf-8", errors="replace")
                data = json.loads(raw)
            except Exception:
                continue
            count_files += 1
            objs = []
            if isinstance(data, dict) and data.get("type") == "bundle" and isinstance(data.get("objects"), list):
                objs = [o for o in data["objects"] if isinstance(o, dict)]
            elif isinstance(data, list):
                objs = [o for o in data if isinstance(o, dict)]
            elif isinstance(data, dict) and "id" in data and "type" in data:
                objs = [data]
            for obj in objs:
                text = _stix_text(obj)
                oid = str(obj.get("id") or hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16])
                otype = str(obj.get("type") or "unknown")
                group = f"mitre-stix:{otype}"
                rec = {
                    "id": f"mitre-stix:{otype}:{hashlib.sha256(oid.encode()).hexdigest()[:20]}",
                    "text": text,
                    "source": "MITRE ATT&CK (STIX 2.x)",
                    "source_id": "mitre-attack-stix-data",
                    "license": "MITRE ATT&CK Terms of Use (see attack.mitre.org/resources/terms-of-use/; attribution required; no endorsement implied)",
                    "provenance": f"repo:{meta.get('repo','')}@{meta.get('immutable_revision','')} (commit {meta.get('immutable_revision_commit','')});archive:{meta['snapshot_file']}:{name};stix_id={oid}",
                    "authorization": "owner-approval-pending-terms:recorded-2026-11-15 (incorporation requires confirmed Terms of Use compliance by owner)",
                    "domain": "cybersecurity_defensive",
                    "group_id": group,
                    "source_version": f"{meta.get('immutable_revision','')}@{meta.get('immutable_revision_commit','')}",
                    "snapshot_sha256": meta["snapshot_sha256"],
                    "lang": "en",
                    "kind": "stix_object" if otype != "relationship" else "stix_relationship",
                    "extra": {"stix_type": otype, "stix_id": oid, "source_file": name},
                }
                records.append(rec)
    with out_path.open("w", encoding="utf-8") as fo:
        for r in records:
            fo.write(json.dumps(r, ensure_ascii=False) + "\n")
    return {"source_id": "mitre-attack-stix-data", "files_scanned": count_files, "records": len(records), "output": str(out_path)}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", default=str(DEFAULT_MANIFEST))
    ap.add_argument("--snapshots-dir", default=str(SNAPSHOTS_DIR))
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--only", nargs="*", default=None, help="subset of source ids")
    args = ap.parse_args(argv)

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    report: dict[str, Any] = {"generated_at": datetime.now(timezone.utc).isoformat(), "manifest": str(args.manifest), "results": []}

    for c in manifest.get("candidates", []):
        sid = c["id"]
        if args.only and sid not in args.only:
            continue
        snap_name = c.get("snapshot_file")
        if not snap_name:
            report["results"].append({"source_id": sid, "status": "SKIP_NO_SNAPSHOT_FILE"})
            continue
        tar_path = Path(args.snapshots_dir) / snap_name
        if not tar_path.is_file():
            report["results"].append({"source_id": sid, "status": "SKIP_MISSING", "path": str(tar_path)})
            continue
        actual = _sha256_file(tar_path)
        if c.get("snapshot_sha256") and actual.lower() != str(c["snapshot_sha256"]).lower():
            report["results"].append({"source_id": sid, "status": "HASH_MISMATCH", "expected": c.get("snapshot_sha256"), "actual": actual})
            continue
        out_path = out_dir / f"{sid}.jsonl"
        try:
            if sid == "python-docs-examples":
                res = build_python_docs(tar_path, c, out_path)
            elif sid == "rust-book-official":
                res = build_rust_book(tar_path, c, out_path)
            elif sid == "go-official-docs-examples":
                res = build_go_docs(tar_path, c, out_path)
            elif sid == "mitre-attack-stix-data":
                res = build_mitre_stix(tar_path, c, out_path)
            else:
                report["results"].append({"source_id": sid, "status": "SKIP_UNKNOWN"})
                continue
            res["status"] = "OK"
            res["tar_sha256"] = actual
            report["results"].append(res)
        except Exception as e:
            report["results"].append({"source_id": sid, "status": "ERROR", "error": str(e)})
    (out_dir / "build_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
