# NIST SSDF human-review packet runbook — 2026-11-12

## Purpose

Create manageable CSV packets from the page-level NIST SSDF review queue. The packets preserve the exact extracted page text, PDF page locator, source PDF SHA-256, and normalized page-text SHA-256. They are review aids only.

## Prerequisites

The page inventory must already exist:

`data/domain/staging/nist_ssdf_page_review_2026-11-12/nist_ssdf_page_review.jsonl`

## Run on VPS

From the repository root:

```bash
python training/native/acquisition/build_nist_ssdf_human_review_batches.py \
  --queue data/domain/staging/nist_ssdf_page_review_2026-11-12/nist_ssdf_page_review.jsonl \
  --output-dir data/domain/staging/nist_ssdf_human_review_batches_2026-11-12 \
  --batch-size 10
```

The output directory must be new or empty. The script validates each page record's format, review-only status, unique page number and record ID, nonempty text, page-text SHA-256, and consistent source PDF SHA-256.

## Expected output for the reported inventory

With 36 extractable pages and batch size 10, expect four CSV files containing 10, 10, 10, and 6 pages. This is an expected count, not a claim that the command has run.

## Human review columns

The following remain blank until a real reviewer completes the review: reviewer, reviewed_at, human_decision, rights_basis, third_party_review_notes, quality_notes, disposition, approval_reference, evidence_uri, evidence_sha256.

## Boundaries

- No approval ledger is created or changed.
- No record becomes training-eligible.
- No training/evaluation corpus is modified.
- A page-level decision is not automatically an approval for every quotation, table, figure, or derived example on that page.
- Independently assess third-party content, technical accuracy, defensive relevance, duplication, privacy, and quality.
- Retain the original PDF and evidence. Do not fill decisions or evidence fields with placeholders.
