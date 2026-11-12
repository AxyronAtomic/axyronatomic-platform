# NIST SSDF review-packet audit runbook

Run after a reviewer has edited one or more CSV packets, or before beginning review to confirm packet integrity.

From the repository root:

```bash
python training/native/acquisition/audit_nist_ssdf_human_review_batches.py \
  --packets-dir data/domain/staging/nist_ssdf_human_review_batches_2026-11-12
```

The audit compares every CSV's SHA-256 and row count with the generated manifest, checks page-number uniqueness and the presence of required human-review columns, and reports pending, complete, incomplete, and invalid decisions.

Optional report file (must not already exist):

```bash
python training/native/acquisition/audit_nist_ssdf_human_review_batches.py \
  --packets-dir data/domain/staging/nist_ssdf_human_review_batches_2026-11-12 \
  --output data/domain/staging/nist_ssdf_human_review_batches_2026-11-12/review_audit_report.json
```

The output report is an audit artifact, not an approval ledger. A row marked APPROVED still requires genuine human evidence and independent legal/governance review. The tool cannot authenticate reviewers, decide copyright questions, verify that evidence URLs resolve, or inspect evidence artifacts. It never modifies CSV packets, creates approvals, or authorizes training.

Exit code 0 means structural audit passed; exit code 2 means errors were found. Pending human review is reported as pending, not as an audit failure.
