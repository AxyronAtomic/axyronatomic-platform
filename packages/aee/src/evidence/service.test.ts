import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createGovernanceHarness, type GovernanceHarness } from "../governance/test-support.ts";
import { EvidenceError, EvidenceService, evaluateEvidence } from "./service.ts";

const harnesses: GovernanceHarness[] = [];
function setup() {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  return { harness, service: new EvidenceService(harness.store, { now: harness.now }) };
}
const commit = "a".repeat(40);
function input(overrides: Record<string, unknown> = {}) {
  return {
    artifactId: "artifact-1",
    artifactType: "model_checkpoint",
    commitSha: commit,
    artifactHash: "b".repeat(64),
    fileHashes: { "model.bin": "c".repeat(64) },
    provenance: { source: "repository-fixture", license: "test-only" },
    executorIdentity: "runner-1",
    environment: { os: "linux", runtime: "node-22", cuda: "not_available" },
    command: "node --test --import tsx packages/aee/src/evidence/service.test.ts",
    rawResult: { passed: true, output: "ok" },
    evidenceClass: "integration" as const,
    generatedBy: "generator-1",
    ...overrides,
  };
}

test("independent verification passes only for the exact artifact and commit", async () => {
  const { service } = setup();
  const evidence = await service.create(input());
  const verified = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierIdentity: "verifier-1",
  });
  assert.equal(verified.status, "verified");
  assert.equal(verified.reason, "independent_verification_passed");
  const wrongCommit = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: "d".repeat(40), verifierIdentity: "verifier-2",
  });
  assert.equal(wrongCommit.status, "rejected");
  assert.equal(wrongCommit.reason, "commit_sha_mismatch");
  const wrongArtifact = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-2", targetCommitSha: commit, verifierIdentity: "verifier-3",
  });
  assert.equal(wrongArtifact.status, "rejected");
  assert.equal(wrongArtifact.reason, "artifact_identity_mismatch");
});

test("generator and executor cannot independently verify their own evidence", async () => {
  const { service } = setup();
  const evidence = await service.create(input());
  const generator = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierIdentity: "generator-1",
  });
  assert.equal(generator.status, "rejected");
  assert.equal(generator.reason, "verifier_not_independent");
  const executor = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierIdentity: "runner-1",
  });
  assert.equal(executor.status, "rejected");
  assert.equal(executor.reason, "verifier_not_independent");
});

test("tampered, incomplete and hash-mismatched evidence is rejected", async () => {
  const { service } = setup();
  const evidence = await service.create(input());
  const tampered = { ...evidence, artifactHash: "e".repeat(64) };
  const tamperedResult = evaluateEvidence(tampered, {
    artifactId: evidence.artifactId, commitSha: commit, verifierIdentity: "verifier-1",
  });
  assert.equal(tamperedResult.passed, false);
  assert.equal(tamperedResult.reason, "evidence_hash_mismatch");
  await assert.rejects(service.create(input({ fileHashes: {} })), (error: unknown) =>
    error instanceof EvidenceError && error.code === "evidence_incomplete");
  await assert.rejects(service.create(input({ rawResult: {} })), (error: unknown) =>
    error instanceof EvidenceError && error.code === "evidence_incomplete");
  await assert.rejects(service.create(input({ commitSha: "not-a-commit" })), (error: unknown) =>
    error instanceof EvidenceError && error.code === "invalid_request");
});

test("unit-test evidence cannot satisfy promotion-level verification", async () => {
  const { service } = setup();
  const evidence = await service.create(input({ evidenceClass: "unit" }));
  const rejected = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierIdentity: "verifier-1", minimumClass: "integration",
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.reason, "evidence_class_below_required_minimum");
  await assert.rejects(
    service.requireVerified({
      evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, minimumClass: "integration",
    }),
    (error: unknown) => error instanceof EvidenceError && error.code === "verification_not_found",
  );
});

test("verified integration evidence is required before promotion and cannot be reused for another commit", async () => {
  const { service } = setup();
  const evidence = await service.create(input());
  await assert.rejects(
    service.requireVerified({
      evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, minimumClass: "integration",
    }),
    (error: unknown) => error instanceof EvidenceError && error.code === "verification_not_found",
  );
  await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierIdentity: "verifier-1",
  });
  const verified = await service.requireVerified({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, minimumClass: "integration",
  });
  assert.equal(verified.status, "verified");
  await assert.rejects(
    service.requireVerified({
      evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: "f".repeat(40), minimumClass: "integration",
    }),
    (error: unknown) => error instanceof EvidenceError && error.code === "verification_not_found",
  );
  await assert.rejects(
    service.requireVerified({
      evidenceId: "missing-evidence", targetArtifactId: "artifact-1", targetCommitSha: commit,
    }),
    (error: unknown) => error instanceof EvidenceError && error.code === "verification_not_found",
  );
});

test("evidence and verification records are append-only", async () => {
  const { harness, service } = setup();
  const evidence = await service.create(input());
  await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierIdentity: "verifier-1",
  });
  assert.throws(
    () => harness.sqlite.prepare("UPDATE aee_evidence_records SET artifact_hash=?").run("0".repeat(64)),
    /aee_immutable_record/,
  );
  assert.throws(
    () => harness.sqlite.prepare("DELETE FROM aee_evidence_verifications").run(),
    /aee_immutable_record/,
  );
  const duplicate = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierIdentity: "verifier-1",
  });
  assert.equal(duplicate.status, "verified");
});

after(() => {
  for (const harness of harnesses) harness.close();
});
