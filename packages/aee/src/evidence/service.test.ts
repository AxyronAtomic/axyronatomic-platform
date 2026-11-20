import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createGovernanceHarness, type GovernanceHarness } from "../governance/test-support.ts";
import { EvidenceError, EvidenceService, computeAttestationHash, evaluateEvidence, hmacAttestationVerifier } from "./service.ts";

const harnesses: GovernanceHarness[] = [];
const commit = "a".repeat(40);

function setup(verifier?: Parameters<typeof hmacAttestationVerifier>[0]) {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const service = new EvidenceService(harness.store, {
    now: harness.now,
    attestationVerifier: verifier ? hmacAttestationVerifier(verifier) : undefined,
  });
  return { harness, service };
}

function base(overrides: Record<string, unknown> = {}) {
  return {
    artifactId: "artifact-1",
    artifactType: "model_checkpoint",
    commitSha: commit,
    artifactHash: "b".repeat(64),
    fileHashes: { "model.bin": "c".repeat(64) },
    declaredProvenance: { source: "repository-fixture", license: "test-only" },
    declaredExecutorIdentity: "runner-1",
    declaredGeneratedBy: "client-declared-generator",
    environment: { os: "linux", runtime: "node-22", cuda: "not_available" },
    command: "node --test --import tsx packages/aee/src/evidence/service.test.ts",
    rawResult: { passed: true, output: "ok" },
    evidenceClass: "integration" as const,
    createdByActorId: "generator-1",
    createdBySessionId: "session-generator-1",
    ...overrides,
  };
}

function attestation(secret = "trusted-secret", overrides: Record<string, unknown> = {}) {
  const payload = { executorIdentity: "trusted-runner-1", runId: "run-1", ...(overrides.payload as object | undefined) };
  const baseAtt = {
    origin: "ci-runner",
    version: "v1",
    payload,
    signature: null as string | null,
  };
  const envelope = {
    expectedHash: (overrides.expectedHash as string | undefined) ?? "ignored",
    payload: baseAtt.payload,
    origin: baseAtt.origin,
    version: baseAtt.version,
  };
  // signature helper below expects caller to compute with actual envelope if needed
  return { ...baseAtt, ...overrides, payload };
}

test("creator identity is derived from authenticated session and client-declared identities are not accredited", async () => {
  const { service } = setup();
  const evidence = await service.create(base({
    declaredGeneratedBy: "spoofed-generator",
    declaredExecutorIdentity: "spoofed-executor",
  }));
  assert.equal(evidence.createdByActorId, "generator-1");
  assert.equal(evidence.createdBySessionId, "session-generator-1");
  assert.equal(evidence.declaredGeneratedBy, "spoofed-generator");
  assert.equal(evidence.declaredExecutorIdentity, "spoofed-executor");
  assert.equal(evidence.verifiedExecutorIdentity, null);
  assert.equal(evidence.trustLevel, "local_untrusted");

  // A verifier using a different actor cannot be considered independent by merely
  // differing from client-declared labels; creator is authenticated identity.
  const creatorVerify = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierActorId: "generator-1", verifierSessionId: "session-other",
  });
  assert.equal(creatorVerify.status, "rejected");
  assert.equal(creatorVerify.reason, "verifier_not_independent");

  const rejected = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierActorId: "verifier-1", verifierSessionId: "session-verifier-1",
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.reason, "attestation_required");
  assert.equal((rejected.checks as any).eligibleForIndependentProduction, false);
  await assert.rejects(service.requireVerified({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, minimumClass: "integration",
  }), (error: unknown) => error instanceof EvidenceError && error.code === "verification_not_found");
});

test("attested execution identity is only accepted from a trusted verifier; missing or unverified attestation is not independent production proof", async () => {
  const secret = "trusted-secret";
  const { service } = setup(secret);
  // Build valid signed attestation matching the service envelope.
  const { canonicalJson } = await import("../governance/canonical.ts");
  const { createHmac } = await import("node:crypto");
  const expectedHash = (await import("../governance/canonical.ts")).hashCanonical({
    artifactId: "artifact-1", artifactType: "model_checkpoint", commitSha: commit,
    artifactHash: "b".repeat(64), command: base().command, rawResult: base().rawResult,
  });
  const payload = { executorIdentity: "trusted-runner-1", runId: "run-1" };
  const signature = createHmac("sha256", secret).update(canonicalJson({
    expectedHash, payload, origin: "ci-runner", version: "v1",
  })).digest("hex");

  const evidence = await service.create(base({
    evidenceClass: "integration",
    attestation: { origin: "ci-runner", version: "v1", payload, signature },
  }));
  assert.equal(evidence.trustLevel, "attested_verified");
  assert.equal(evidence.verifiedExecutorIdentity, "trusted-runner-1");
  assert.equal(evidence.attestation?.verified, true);
  assert.equal(evidence.attestationHash, computeAttestationHash({ origin: "ci-runner", version: "v1", payload, signature }));

  // Creator cannot verify.
  const creator = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierActorId: "generator-1", verifierSessionId: "session-generator-1",
  });
  assert.equal(creator.reason, "verifier_not_independent");

  // Verified executor identity also cannot self-verify as third party.
  const executorAsVerifier = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierActorId: "trusted-runner-1", verifierSessionId: "session-runner",
  });
  assert.equal(executorAsVerifier.reason, "verifier_not_independent");

  const ok = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierActorId: "verifier-1", verifierSessionId: "session-verifier-1",
  });
  assert.equal(ok.status, "verified");
  assert.equal(ok.reason, "independent_verification_passed");
  assert.equal((ok.checks as any).eligibleForIndependentProduction, true);
});

test("production evidence without trusted attestation is rejected", async () => {
  const { service } = setup();
  await assert.rejects(service.create(base({ evidenceClass: "production" })), (error: unknown) =>
    error instanceof EvidenceError && error.code === "attestation_required");
  await assert.rejects(service.create(base({
    evidenceClass: "production",
    attestation: { origin: "ci", version: "v1", payload: { executorIdentity: "x" }, signature: "0".repeat(64) },
  })), (error: unknown) => error instanceof EvidenceError && error.code === "attestation_required");
});

test("tampered attestation/hash/commit/artifact/reuse is rejected or not trusted", async () => {
  const secret = "trusted-secret";
  const { canonicalJson, hashCanonical } = await import("../governance/canonical.ts");
  const { createHmac } = await import("node:crypto");
  const expectedHash = hashCanonical({
    artifactId: "artifact-1", artifactType: "model_checkpoint", commitSha: commit,
    artifactHash: "b".repeat(64), command: base().command, rawResult: base().rawResult,
  });
  const payload = { executorIdentity: "trusted-runner-1", runId: "run-1" };
  const signature = createHmac("sha256", secret).update(canonicalJson({
    expectedHash, payload, origin: "ci-runner", version: "v1",
  })).digest("hex");
  const { service } = setup(secret);
  const evidence = await service.create(base({
    attestation: { origin: "ci-runner", version: "v1", payload, signature },
  }));

  // Tampered attestation payload/hash in stored record is detected.
  const tampered = { ...evidence, attestation: { ...evidence.attestation!, payload: { executorIdentity: "other", runId: "x" } } };
  const result = evaluateEvidence(tampered as any, {
    artifactId: evidence.artifactId, commitSha: commit, verifierActorId: "verifier-1",
  });
  assert.equal(result.passed, false);
  assert.match(result.reason, /attestation_invalid|evidence_hash_mismatch/);

  const wrongCommit = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: "d".repeat(40),
    verifierActorId: "verifier-1", verifierSessionId: "session-verifier-1",
  });
  assert.equal(wrongCommit.reason, "commit_sha_mismatch");

  // Reuse attempt: same attestation hash cannot be represented as a different
  // verified record without changing evidence hash; verifier rejects wrong target.
  const wrongArtifact = await service.verify({
    evidenceId: evidence.id, targetArtifactId: "artifact-2", targetCommitSha: commit,
    verifierActorId: "verifier-1", verifierSessionId: "session-verifier-1",
  });
  assert.equal(wrongArtifact.reason, "artifact_identity_mismatch");
});

test("unit/integration evidence remains local audit unless independently production-eligible; records are append-only", async () => {
  const { harness, service } = setup();
  const unit = await service.create(base({ evidenceClass: "unit" }));
  const rejected = await service.verify({
    evidenceId: unit.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierActorId: "verifier-1", verifierSessionId: "session-verifier-1", minimumClass: "integration",
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.reason, "evidence_class_below_required_minimum");
  await assert.rejects(service.requireVerified({
    evidenceId: unit.id, targetArtifactId: "artifact-1", targetCommitSha: commit, minimumClass: "integration",
  }), (error: unknown) => error instanceof EvidenceError && error.code === "verification_not_found");

  await service.verify({
    evidenceId: unit.id, targetArtifactId: "artifact-1", targetCommitSha: commit,
    verifierActorId: "verifier-1", verifierSessionId: "session-verifier-1",
  });
  const verifications = await service.listVerifications(unit.id);
  assert.equal(verifications.length >= 1, true);
  assert.throws(() => harness.sqlite.prepare("UPDATE aee_evidence_records SET artifact_hash=?").run("0".repeat(64)), /aee_immutable_record/);
  assert.throws(() => harness.sqlite.prepare("DELETE FROM aee_evidence_verifications").run(), /aee_immutable_record/);
});

test("attestation reuse and concurrent verification are handled safely", async () => {
  const secret = "trusted-secret";
  const { canonicalJson, hashCanonical } = await import("../governance/canonical.ts");
  const { createHmac } = await import("node:crypto");
  const mk = (artifactId: string) => {
    const rawResult = { passed: true, artifactId };
    const expectedHash = hashCanonical({
      artifactId, artifactType: "model_checkpoint", commitSha: commit,
      artifactHash: "b".repeat(64), command: base().command, rawResult,
    });
    const payload = { executorIdentity: "trusted-runner-1", runId: "run-reuse" };
    const signature = createHmac("sha256", secret).update(canonicalJson({
      expectedHash, payload, origin: "ci-runner", version: "v1",
    })).digest("hex");
    return { rawResult, attestation: { origin: "ci-runner", version: "v1", payload, signature } };
  };
  const { service } = setup(secret);
  const rawResult = { passed: true, artifactId: "artifact-1" };
  const expectedHash = hashCanonical({
    artifactId: "artifact-1", artifactType: "model_checkpoint", commitSha: commit,
    artifactHash: "b".repeat(64), command: base().command, rawResult,
  });
  const payload = { executorIdentity: "trusted-runner-1", runId: "run-reuse" };
  const signature = createHmac("sha256", secret).update(canonicalJson({
    expectedHash, payload, origin: "ci-runner", version: "v1",
  })).digest("hex");
  const attestation = { origin: "ci-runner", version: "v1", payload, signature };
  const evidence = await service.create(base({ rawResult, attestation }));
  // Reusing the same attestation token for a different evidence record must be rejected.
  await assert.rejects(service.create(base({
    artifactId: "artifact-2",
    artifactHash: "d".repeat(64),
    rawResult: { passed: true, artifactId: "artifact-2" },
    attestation,
  })), (error: unknown) => error instanceof EvidenceError && error.code === "attestation_reused");

  const [a, b] = await Promise.all([
    service.verify({ evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierActorId: "verifier-c", verifierSessionId: "session-c" }),
    service.verify({ evidenceId: evidence.id, targetArtifactId: "artifact-1", targetCommitSha: commit, verifierActorId: "verifier-c", verifierSessionId: "session-c" }),
  ]);
  assert.equal(a.status, "verified");
  assert.equal(b.status, "verified");
  assert.equal((await service.listVerifications(evidence.id)).filter(v => v.verifierActorId === "verifier-c").length, 1);
});

test("persistence failures fail closed", async () => {
  const { harness, service } = setup();
  harness.close();
  await assert.rejects(service.create(base()), (error: unknown) =>
    (error as { code?: string } | null)?.code === "unavailable"
    || /governance_store_unavailable|aee_evidence/.test(String((error as Error)?.message ?? error)));
});

after(() => {
  for (const harness of harnesses) {
    try { harness.close(); } catch {}
  }
});
