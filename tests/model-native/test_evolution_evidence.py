import unittest

from evolution_engine.evidence import (
    EvidenceClaims, EvidenceVerificationError, sign_evidence, verify_evidence,
)


class SignedEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.key = b"test-only-secret-key-material-32-bytes-minimum"
        self.claims = EvidenceClaims(
            experiment_id="a" * 64,
            checkpoint_sha256="b" * 64,
            source_commit="c" * 40,
            corpus_sha256="d" * 64,
            tokenizer_sha256="e" * 64,
            evaluation_suite_id="suite-v1",
            evaluation_policy_id="policy-v1",
            run_id="run-2026-001",
            sample_count=128,
            metrics={"loss": 0.42, "accuracy": 0.91},
            created_at="2026-11-10T12:00:00+00:00",
        )
        self.envelope = sign_evidence(
            self.claims, key_id="eval-key-v1", signer_id="trusted-evaluator",
            secret_key=self.key,
        )

    def test_signed_evidence_verifies_and_binds_expected_provenance(self):
        verified = verify_evidence(
            self.envelope,
            trusted_keys={"eval-key-v1": self.key},
            expected={
                "experiment_id": "a" * 64,
                "checkpoint_sha256": "b" * 64,
                "source_commit": "c" * 40,
                "evaluation_suite_id": "suite-v1",
                "evaluation_policy_id": "policy-v1",
            },
        )
        self.assertEqual(verified.signer_id, "trusted-evaluator")
        self.assertEqual(verified.claims_sha256, self.claims.claims_sha256)

    def test_unknown_key_is_rejected(self):
        with self.assertRaisesRegex(EvidenceVerificationError, "untrusted_evidence_key"):
            verify_evidence(self.envelope, trusted_keys={})

    def test_tampered_signer_identity_is_rejected(self):
        damaged = self.envelope.to_dict()
        damaged["signer_id"] = "attacker-controlled-identity"
        with self.assertRaisesRegex(EvidenceVerificationError, "evidence_signature_invalid"):
            verify_evidence(damaged, trusted_keys={"eval-key-v1": self.key})

    def test_tampered_metrics_are_rejected(self):
        damaged = self.envelope.to_dict()
        damaged["claims"]["metrics"]["loss"] = 0.01
        with self.assertRaisesRegex(EvidenceVerificationError, "evidence_signature_invalid"):
            verify_evidence(damaged, trusted_keys={"eval-key-v1": self.key})

    def test_expected_checkpoint_mismatch_is_rejected(self):
        with self.assertRaisesRegex(EvidenceVerificationError, "evidence_provenance_mismatch:checkpoint_sha256"):
            verify_evidence(
                self.envelope, trusted_keys={"eval-key-v1": self.key},
                expected={"checkpoint_sha256": "f" * 64},
            )

    def test_short_key_and_invalid_claims_are_rejected(self):
        with self.assertRaisesRegex(EvidenceVerificationError, "at_least_32_bytes"):
            sign_evidence(self.claims, key_id="k", signer_id="s", secret_key=b"short")
        with self.assertRaisesRegex(EvidenceVerificationError, "created_at_must_be_utc_iso8601"):
            EvidenceClaims(
                experiment_id="a" * 64, checkpoint_sha256="b" * 64,
                source_commit="c" * 40, corpus_sha256="d" * 64,
                tokenizer_sha256="e" * 64, evaluation_suite_id="suite",
                evaluation_policy_id="policy", run_id="run", sample_count=1,
                metrics={"loss": 1.0}, created_at="2026-11-10T12:00:00",
            )

    def test_unknown_claim_field_is_rejected(self):
        damaged = self.envelope.to_dict()
        damaged["claims"]["unbound_field"] = "not part of the schema"
        with self.assertRaises(TypeError):
            verify_evidence(damaged, trusted_keys={"eval-key-v1": self.key})


if __name__ == "__main__":
    unittest.main()
