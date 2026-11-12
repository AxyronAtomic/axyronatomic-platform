#!/usr/bin/env python3
"""Acquire source snapshots into a review-only staging area; never creates the approved corpus."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

CISA_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json"
CISA_LICENSE = "https://www.cisa.gov/sites/default/files/licenses/kev/license.txt"
HF_API = "https://huggingface.co/api/datasets/openai/gsm8k"
HF_DATASET = "openai/gsm8k"
HF_CARD = "https://huggingface.co/datasets/openai/gsm8k"
USER_AGENT = "AXYRON-ATOMIC-domain-source-acquisition/1.0"


def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=90) as response:
        return response.read()


def write_jsonl(path: Path, rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8", newline="\n") as stream:
        for row in rows:
            stream.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def acquire_cisa(out: Path) -> dict:
    raw = fetch(CISA_URL)
    payload = json.loads(raw)
    vulnerabilities = payload.get("vulnerabilities")
    if not isinstance(vulnerabilities, list) or not vulnerabilities:
        raise ValueError("CISA feed has no vulnerabilities array")
    revision = str(payload.get("catalogVersion") or payload.get("dateReleased") or "unknown")
    rows = []
    for item in vulnerabilities:
        cve = item.get("cveID")
        if not isinstance(cve, str) or not cve.strip():
            continue
        text = (
            f"CVE: {cve}. Vendor: {item.get('vendorProject', 'unknown')}. "
            f"Product: {item.get('product', 'unknown')}. "
            f"Vulnerability: {item.get('vulnerabilityName', 'unknown')}. "
            f"Description: {item.get('shortDescription', '')}. "
            f"Required defensive action: {item.get('requiredAction', '')}. "
            f"Date added: {item.get('dateAdded', '')}. "
            f"Remediation due date: {item.get('dueDate', '')}. "
            f"Known ransomware campaign use: {item.get('knownRansomwareCampaignUse', '')}."
        ).strip()
        rows.append({
            "id": f"cisa-kev-{cve}",
            "text": text,
            "source": "CISA Known Exploited Vulnerabilities catalog",
            "license": "CC0-1.0",
            "provenance": f"{CISA_URL}#catalogVersion={revision};cveID={cve};feed_sha256={sha256(raw)}",
            "authorization": CISA_LICENSE,
            "domain": "cybersecurity_defensive",
            "group_id": f"cisa-kev-{cve}",
            "review_status": "CANDIDATE_HUMAN_REVIEW_REQUIRED",
        })
    raw_path = out / "cisa_kev_source.json"
    raw_path.write_bytes(raw)
    jsonl_path = out / "cisa_kev_candidate.jsonl"
    write_jsonl(jsonl_path, rows)
    return {
        "source": "cisa-kev",
        "revision": revision,
        "download_url": CISA_URL,
        "downloaded_at_utc": datetime.now(timezone.utc).isoformat(),
        "raw_file": raw_path.name,
        "raw_sha256": sha256(raw),
        "candidate_jsonl": jsonl_path.name,
        "candidate_sha256": sha256(jsonl_path.read_bytes()),
        "records": len(rows),
        "status": "STAGING_ONLY_NOT_APPROVED",
        "license_evidence": CISA_LICENSE,
    }


def acquire_gsm8k(out: Path) -> dict:
    api = json.loads(fetch(HF_API))
    revision = api.get("sha")
    if not isinstance(revision, str) or len(revision) < 20:
        raise ValueError("Could not resolve immutable GSM8K dataset revision")
    try:
        from datasets import load_dataset
    except ImportError as exc:
        raise RuntimeError("Install datasets on the VPS: python -m pip install datasets") from exc
    dataset = load_dataset(HF_DATASET, "main", revision=revision)
    train_rows = []
    eval_rows = []
    for index, row in enumerate(dataset["train"]):
        question, answer = row.get("question"), row.get("answer")
        if not isinstance(question, str) or not isinstance(answer, str):
            continue
        train_rows.append({
            "id": f"gsm8k-main-train-{index}",
            "text": f"Problem: {question}\nSolution: {answer}",
            "source": HF_DATASET,
            "license": "MIT",
            "provenance": f"{HF_CARD}/tree/{revision}/main/train;row={index}",
            "authorization": f"{HF_CARD}/blob/{revision}/README.md",
            "domain": "reasoning",
            "group_id": f"gsm8k-main-train-{index}",
            "review_status": "CANDIDATE_HUMAN_REVIEW_REQUIRED",
        })
    for index, row in enumerate(dataset["test"]):
        question, answer = row.get("question"), row.get("answer")
        if not isinstance(question, str) or not isinstance(answer, str):
            continue
        eval_rows.append({
            "id": f"gsm8k-main-test-{index}",
            "domain": "reasoning",
            "prompt": question,
            "completion": answer,
            "source": HF_DATASET,
            "license": "MIT",
            "provenance": f"{HF_CARD}/tree/{revision}/main/test;row={index}",
            "authorization": f"{HF_CARD}/blob/{revision}/README.md",
            "group_id": f"gsm8k-main-test-{index}",
            "review_status": "CANDIDATE_EVALUATION_HUMAN_REVIEW_REQUIRED",
        })
    train_path = out / "gsm8k_train_candidate.jsonl"
    eval_path = out / "gsm8k_test_eval_candidate.jsonl"
    write_jsonl(train_path, train_rows)
    write_jsonl(eval_path, eval_rows)
    return {
        "source": HF_DATASET,
        "revision": revision,
        "license": "MIT (dataset card; exact snapshot still requires review)",
        "train_candidate": train_path.name,
        "train_sha256": sha256(train_path.read_bytes()),
        "train_records": len(train_rows),
        "test_evaluation_candidate": eval_path.name,
        "test_sha256": sha256(eval_path.read_bytes()),
        "test_records": len(eval_rows),
        "status": "STAGING_ONLY_NOT_APPROVED",
    }



PYTHON_REPO_API = "https://api.github.com/repos/python/cpython"
PYTHON_LICENSE = "https://github.com/python/cpython/blob/{revision}/Doc/license.rst"
PYTHON_LICENSE_PAGE = "https://docs.python.org/3/license.html"


def acquire_python_docs(out: Path) -> dict:
    """Extract only explicitly Python-labelled documentation code blocks from a pinned CPython tree."""
    headers = {"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"}
    def github_json(url: str) -> dict:
        request = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(request, timeout=90) as response:
            return json.loads(response.read())
    commit = github_json(f"{PYTHON_REPO_API}/commits/main")
    revision = commit.get("sha")
    if not isinstance(revision, str) or len(revision) != 40:
        raise ValueError("Could not resolve immutable CPython commit")
    tree = github_json(f"{PYTHON_REPO_API}/git/trees/{revision}?recursive=1")
    if tree.get("truncated"):
        raise RuntimeError("CPython tree response is truncated; refusing incomplete extraction")
    candidates = []
    file_count = 0
    for entry in tree.get("tree", []):
        path = entry.get("path", "")
        if entry.get("type") != "blob" or not path.endswith(".rst"):
            continue
        allowed = ("Doc/tutorial/", "Doc/library/", "Doc/howto/", "Doc/reference/", "Doc/extending/", "Doc/using/")
        if not path.startswith(allowed):
            continue
        file_count += 1
        raw_url = f"https://raw.githubusercontent.com/python/cpython/{revision}/{path}"
        source = fetch(raw_url).decode("utf-8", errors="replace")
        # Files with explicit third-party/copyright notices are not ingested automatically.
        suspicious = bool(re.search(r"(?i)(copyright|all rights reserved|third[- ]party|license notice)", source))
        lines = source.splitlines()
        i = 0
        while i < len(lines):
            match = re.match(r"^(\s*)\.\.\s+code-block::\s*python\s*$", lines[i], re.I)
            if not match:
                i += 1
                continue
            base_indent = len(match.group(1).expandtabs(8))
            directive_line = i + 1
            j = i + 1
            while j < len(lines) and (not lines[j].strip() or len(lines[j]) - len(lines[j].lstrip()) > base_indent):
                j += 1
            block_start = i + 1
            while block_start < j and (not lines[block_start].strip() or re.match(r"^\s*:[A-Za-z0-9_-]+:", lines[block_start])):
                block_start += 1
            if block_start >= j:
                i = j
                continue
            code_indent = min(len(lines[k]) - len(lines[k].lstrip()) for k in range(block_start, j) if lines[k].strip())
            code = "\n".join(line[code_indent:] if line.strip() else "" for line in lines[block_start:j]).strip()
            end_line = j
            if len(code) >= 80:
                candidates.append({
                    "id": f"cpython-doc-{hashlib.sha256((path+':'+str(directive_line)).encode()).hexdigest()[:20]}",
                    "text": code,
                    "source": "CPython official documentation Python code examples",
                    "license": "PSF-2.0 AND 0BSD (code examples only; Python >= 3.8.6)",
                    "provenance": f"https://github.com/python/cpython/blob/{revision}/{path}#L{directive_line}-L{end_line}",
                    "authorization": PYTHON_LICENSE.format(revision=revision) + "; " + PYTHON_LICENSE_PAGE,
                    "domain": "software_engineering",
                    "group_id": f"cpython-doc-file-{path}",
                    "review_status": "CANDIDATE_HUMAN_REVIEW_REQUIRED" if not suspicious else "CANDIDATE_BLOCKED_FILE_NOTICE_REVIEW",
                })
            i = j
    target = out / "python_docs_examples_candidate.jsonl"
    write_jsonl(target, candidates)
    return {
        "source": "python/cpython Doc/**/*.rst",
        "revision": revision,
        "scanned_rst_files": file_count,
        "candidate_blocks": len(candidates),
        "review_required_blocks": sum(r["review_status"] == "CANDIDATE_HUMAN_REVIEW_REQUIRED" for r in candidates),
        "blocked_notice_blocks": sum(r["review_status"] == "CANDIDATE_BLOCKED_FILE_NOTICE_REVIEW" for r in candidates),
        "candidate_jsonl": target.name,
        "candidate_sha256": sha256(target.read_bytes()),
        "license_scope": "Only Python code examples in documentation from Python 3.8.6 onward; PSF-2.0 and Zero-Clause BSD. File-level third-party/copyright indicators are flagged for manual review.",
        "status": "STAGING_ONLY_NOT_APPROVED",
    }

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, help="Review staging directory; must not be the approved corpus directory")
    args = parser.parse_args()
    out = Path(args.output).expanduser().resolve()
    out.mkdir(parents=True, exist_ok=True)
    if out.name.lower() in {"input", "approved", "corpus"}:
        raise SystemExit("Refusing to write candidate data into an approved corpus/input directory")
    report = {
        "format": "axyron-domain-source-staging-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "warning": "Candidate snapshots only. Human legal, privacy, provenance and quality approval is required before conversion into the official corpus.",
        "sources": [acquire_cisa(out), acquire_gsm8k(out), acquire_python_docs(out)],
    }
    report_path = out / "acquisition_manifest.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"STAGING_ONLY: {report_path}")


if __name__ == "__main__":
    main()
