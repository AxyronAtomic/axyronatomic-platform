import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  EvidenceAttestation,
  EvidenceClass,
  EvidenceRecord,
  EvidenceTrustLevel,
  EvidenceVerificationRecord,
  GovernanceStore,
} from "@axyron/aee-contracts";
import { canonicalJson, hashCanonical, isCommitSha, isHex64, requiredString, sha256Hex } from "../governance/canonical.ts";

export type EvidenceErrorCode =
  | "invalid_request"
  | "evidence_not_found"
  | "evidence_hash_mismatch"
  | "evidence_incomplete"
  | "identity_unverified"
  | "attestation_required"
  | "attestation_invalid"
  | "attestation_reused"
  | "independent_verification_required"
  | "verification_failed"
  | "verification_not_found"
  | "verification_conflict";

export class EvidenceError extends Error {
  readonly code: EvidenceErrorCode;
  constructor(code: EvidenceErrorCode) {
    super(`aee_evidence_${code}`);
    this.name = "EvidenceError";
    this.code = code;
  }
}

export interface AttestationInput {
  origin: string;
  version: string;
  /** Canonical payload attested by a verifiable execution source. */
  payload: Record<string, unknown>;
  /** Detached signature over the canonical attestation envelope. */
  signature?: string | null;
}

export interface CreateEvidenceInput {
  artifactId: string;
  artifactType: string;
  commitSha: string;
  artifactHash: string;
  fileHashes: Record<string, string>;
  /** Declared provenance metadata; never trusted as verified identity/provenance. */
  declaredProvenance?: Record<string, unknown> | null;
  /** Client-declared executor label; stored for audit only. */
  declaredExecutorIdentity?: string | null;
  /** Client-declared generator label; stored for audit only. */
  declaredGeneratedBy?: string | null;
  environment: Record<string, unknown>;
  command: string;
  rawResult: Record<string, unknown>;
  evidenceClass: EvidenceClass;
  metadata?: Record<string, unknown> | null;
  /**
   * Verifiable execution/provenance attestation. If absent, the evidence is
   * recorded as local/untrusted and cannot be elevated to independent
   * production verification.
   */
  attestation?: AttestationInput | null;
}

export interface VerifyEvidenceInput {
  evidenceId: string;
  targetArtifactId: string;
  targetCommitSha: string;
  verifierActorId: string;
  verifierSessionId: string;
  verifierVersion?: string;
  minimumClass?: EvidenceClass;
}

export interface AttestationVerifier {
  /**
   * Verify the detached signature and bind it to the expected execution context.
   * Must return null when attestation cannot be trusted/verified.
   */
  verify(input: {
    evidenceId: string;
    artifactId: string;
    artifactType: string;
    commitSha: string;
    artifactHash: string;
    command: string;
    declaredExecutorIdentity: string | null;
    declaredGeneratedBy: string | null;
    rawResult: Record<string, unknown>;
    environment: Record<string, unknown>;
    attestation: AttestationInput;
    expectedHash: string;
  }): { executorIdentity: string; verifiedProvenance?: Record<string, unknown> } | null;
}

const CLASS_RANK: Record<EvidenceClass, number> = { unit: 0, integration: 1, production: 2 };

function nonEmptyObject(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return null;
  return value as Record<string, unknown>;
}

function validateCreate(input: CreateEvidenceInput): void {
  requiredString(input.artifactId, "artifact_id", 1, 200);
  requiredString(input.artifactType, "artifact_type", 1, 120);
  if (!isCommitSha(input.commitSha)) throw new EvidenceError("invalid_request");
  if (!isHex64(input.artifactHash)) throw new EvidenceError("invalid_request");
  const files = nonEmptyObject(input.fileHashes);
  if (!files) throw new EvidenceError("evidence_incomplete");
  for (const [name, hash] of Object.entries(files)) {
    requiredString(name, "file_name", 1, 500);
    if (typeof hash !== "string" || !isHex64(hash)) throw new EvidenceError("invalid_request");
  }
  if (!nonEmptyObject(input.environment)) throw new EvidenceError("evidence_incomplete");
  requiredString(input.command, "command", 1, 4000);
  const result = nonEmptyObject(input.rawResult);
  if (!result || (typeof result.passed !== "boolean" && typeof result.status !== "string")) {
    throw new EvidenceError("evidence_incomplete");
  }
  if (!["unit", "integration", "production"].includes(input.evidenceClass)) {
    throw new EvidenceError("invalid_request");
  }
  if (input.declaredExecutorIdentity !== undefined && input.declaredExecutorIdentity !== null) {
    requiredString(input.declaredExecutorIdentity, "declared_executor_identity", 1, 200);
  }
  if (input.declaredGeneratedBy !== undefined && input.declaredGeneratedBy !== null) {
    requiredString(input.declaredGeneratedBy, "declared_generated_by", 1, 200);
  }
  if (input.attestation) {
    requiredString(input.attestation.origin, "attestation_origin", 1, 200);
    requiredString(input.attestation.version, "attestation_version", 1, 120);
    if (!nonEmptyObject(input.attestation.payload)) throw new EvidenceError("attestation_invalid");
    if (input.attestation.signature !== undefined && input.attestation.signature !== null) {
      requiredString(input.attestation.signature, "attestation_signature", 16, 4096);
    }
  }
}

export function computeAttestationHash(attestation: AttestationInput): string {
  return hashCanonical({
    origin: attestation.origin,
    version: attestation.version,
    payload: attestation.payload,
    signature: attestation.signature ?? null,
  });
}

export function computeEvidenceHash(record: Omit<EvidenceRecord, "evidenceHash">): string {
  return hashCanonical({
    id: record.id,
    artifactId: record.artifactId,
    artifactType: record.artifactType,
    commitSha: record.commitSha,
    artifactHash: record.artifactHash,
    fileHashes: record.fileHashes,
    declaredProvenance: record.declaredProvenance,
    verifiedProvenance: record.verifiedProvenance,
    declaredExecutorIdentity: record.declaredExecutorIdentity,
    verifiedExecutorIdentity: record.verifiedExecutorIdentity,
    environment: record.environment,
    command: record.command,
    rawResult: record.rawResult,
    evidenceClass: record.evidenceClass,
    createdByActorId: record.createdByActorId,
    createdBySessionId: record.createdBySessionId,
    declaredGeneratedBy: record.declaredGeneratedBy,
    attestation: record.attestation,
    trustLevel: record.trustLevel,
    attestationHash: record.attestationHash,
    metadata: record.metadata,
    createdAt: record.createdAt.toISOString(),
  });
}

export interface EvidenceCheckResult {
  passed: boolean;
  reason: string;
  checks: Record<string, unknown>;
  expectedHash: string;
  actualHash: string;
  eligibleForIndependentProduction: boolean;
}

export function evaluateEvidence(evidence: EvidenceRecord, target: {
  artifactId: string;
  commitSha: string;
  verifierActorId: string;
  verifierSessionId?: string;
  minimumClass?: EvidenceClass;
}): EvidenceCheckResult {
  const checks: Record<string, unknown> = {};
  const expectedHash = computeEvidenceHash({
    id: evidence.id,
    artifactId: evidence.artifactId,
    artifactType: evidence.artifactType,
    commitSha: evidence.commitSha,
    artifactHash: evidence.artifactHash,
    fileHashes: evidence.fileHashes,
    declaredProvenance: evidence.declaredProvenance,
    verifiedProvenance: evidence.verifiedProvenance,
    declaredExecutorIdentity: evidence.declaredExecutorIdentity,
    verifiedExecutorIdentity: evidence.verifiedExecutorIdentity,
    environment: evidence.environment,
    command: evidence.command,
    rawResult: evidence.rawResult,
    evidenceClass: evidence.evidenceClass,
    createdByActorId: evidence.createdByActorId,
    createdBySessionId: evidence.createdBySessionId,
    declaredGeneratedBy: evidence.declaredGeneratedBy,
    attestation: evidence.attestation,
    trustLevel: evidence.trustLevel,
    attestationHash: evidence.attestationHash,
    metadata: evidence.metadata,
    createdAt: evidence.createdAt,
  });
  const fail = (reason: string) => ({
    passed: false,
    reason,
    checks,
    expectedHash: evidence.evidenceHash,
    actualHash: expectedHash,
    eligibleForIndependentProduction: false,
  });

  checks.hashMatch = evidence.evidenceHash === expectedHash;
  if (!checks.hashMatch) return { ...fail("evidence_hash_mismatch"), actualHash: expectedHash };
  checks.artifactMatch = target.artifactId === evidence.artifactId;
  if (!checks.artifactMatch) return fail("artifact_identity_mismatch");
  checks.commitMatch = target.commitSha === evidence.commitSha;
  if (!checks.commitMatch) return fail("commit_sha_mismatch");
  checks.artifactHashValid = isHex64(evidence.artifactHash);
  if (!checks.artifactHashValid) return fail("artifact_hash_invalid");
  checks.commitShaValid = isCommitSha(evidence.commitSha);
  if (!checks.commitShaValid) return fail("commit_sha_invalid");
  checks.fileHashesPresent = Object.keys(evidence.fileHashes).length > 0
    && Object.values(evidence.fileHashes).every((hash) => typeof hash === "string" && isHex64(hash));
  if (!checks.fileHashesPresent) return fail("file_hashes_invalid");
  checks.environmentPresent = Object.keys(evidence.environment).length > 0;
  if (!checks.environmentPresent) return fail("environment_missing");
  checks.commandPresent = typeof evidence.command === "string" && evidence.command.length > 0;
  if (!checks.commandPresent) return fail("command_missing");
  checks.resultPresent = Object.keys(evidence.rawResult).length > 0
    && (typeof evidence.rawResult.passed === "boolean" || typeof evidence.rawResult.status === "string");
  if (!checks.resultPresent) return fail("original_result_missing");
  checks.creatorAuthenticated = typeof evidence.createdByActorId === "string" && evidence.createdByActorId.length > 0
    && typeof evidence.createdBySessionId === "string" && evidence.createdBySessionId.length > 0;
  if (!checks.creatorAuthenticated) return fail("identity_unverified");

  // Declared identities are audit-only and MUST NOT be accepted as proof.
  checks.declaredIdentitiesOnly = {
    declaredExecutorIdentity: evidence.declaredExecutorIdentity,
    declaredGeneratedBy: evidence.declaredGeneratedBy,
  };
  checks.creatorIndependent = target.verifierActorId !== evidence.createdByActorId;
  checks.verifiedExecutorIndependent = !evidence.verifiedExecutorIdentity
    || target.verifierActorId !== evidence.verifiedExecutorIdentity;
  checks.sessionIndependent = !target.verifierSessionId || target.verifierSessionId !== evidence.createdBySessionId;
  checks.independentVerifier = checks.creatorIndependent && checks.verifiedExecutorIndependent && checks.sessionIndependent;
  if (!checks.independentVerifier) return fail("verifier_not_independent");

  const trustLevel = evidence.trustLevel;
  checks.trustLevel = trustLevel;
  checks.attestationPresent = Boolean(evidence.attestation);
  checks.attestationHashPresent = typeof evidence.attestationHash === "string" && isHex64(evidence.attestationHash);
  checks.attestationHashMatch = !evidence.attestation
    || (checks.attestationHashPresent && evidence.attestationHash === computeAttestationHash({
      origin: evidence.attestation.origin,
      version: evidence.attestation.version,
      payload: evidence.attestation.payload ?? {},
      signature: evidence.attestation.signature ?? null,
    }));
  if (!checks.attestationHashMatch) return fail("attestation_invalid");
  checks.verifiedExecutorPresent = typeof evidence.verifiedExecutorIdentity === "string" && evidence.verifiedExecutorIdentity.length > 0;
  checks.verifiedProvenancePresent = Object.keys(evidence.verifiedProvenance).length > 0;
  checks.attestationVerified = evidence.attestation?.verified === true;
  checks.classAllowed = target.minimumClass === undefined
    || CLASS_RANK[evidence.evidenceClass] >= CLASS_RANK[target.minimumClass];
  if (!checks.classAllowed) return fail("evidence_class_below_required_minimum");

  // Without a verified attestation and verified execution identity, evidence may
  // be recorded for local audit but can never be independent/production proof.
  const productionEligible = checks.attestationPresent
    && checks.attestationVerified
    && checks.verifiedExecutorPresent
    && checks.verifiedProvenancePresent
    && trustLevel === "attested_verified";
  checks.productionEligible = productionEligible;
  if (!checks.attestationPresent) return fail("attestation_required");
  if (!productionEligible) return fail("identity_or_attestation_unverified");

  return {
    passed: true,
    reason: "independent_verification_passed",
    checks,
    expectedHash,
    actualHash: expectedHash,
    eligibleForIndependentProduction: true,
  };
}

export interface EvidenceServiceOptions {
  now?: () => Date;
  nextId?: () => string;
  attestationVerifier?: AttestationVerifier | null;
}

/**
 * Default verifier: fail closed. A detached signature or payload alone is never
 * sufficient without a trusted verification implementation.
 */
export const noTrustedAttestationVerifier: AttestationVerifier = {
  verify: () => null,
};

export class EvidenceService {
  private readonly now: () => Date;
  private readonly nextId: () => string;
  private readonly attestationVerifier: AttestationVerifier | null;

  constructor(private readonly store: GovernanceStore, options: EvidenceServiceOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.nextId = options.nextId ?? (() => randomUUID());
    this.attestationVerifier = options.attestationVerifier ?? null;
  }

  async create(input: CreateEvidenceInput & { createdByActorId: string; createdBySessionId: string }): Promise<EvidenceRecord> {
    validateCreate(input);
    const createdByActorId = requiredString(input.createdByActorId, "created_by_actor_id", 1, 200);
    const createdBySessionId = requiredString(input.createdBySessionId, "created_by_session_id", 1, 200);
    const now = this.now();
    const declaredExecutorIdentity = input.declaredExecutorIdentity?.trim() || null;
    const declaredGeneratedBy = input.declaredGeneratedBy?.trim() || null;
    const declaredProvenance = nonEmptyObject(input.declaredProvenance) ?? {};
    let attestation: EvidenceAttestation | null = null;
    let trustLevel: EvidenceTrustLevel = "local_untrusted";
    let verifiedExecutorIdentity: string | null = null;
    let verifiedProvenance: Record<string, unknown> = {};
    let attestationHash: string | null = null;

    if (input.attestation) {
      attestationHash = computeAttestationHash(input.attestation);
      const expectedEnvelope = hashCanonical({
        artifactId: input.artifactId,
        artifactType: input.artifactType,
        commitSha: input.commitSha,
        artifactHash: input.artifactHash,
        command: input.command,
        rawResult: input.rawResult,
      });
      const verified = this.attestationVerifier?.verify({
        evidenceId: "pending",
        artifactId: input.artifactId,
        artifactType: input.artifactType,
        commitSha: input.commitSha,
        artifactHash: input.artifactHash,
        command: input.command,
        declaredExecutorIdentity,
        declaredGeneratedBy,
        rawResult: input.rawResult,
        environment: input.environment,
        attestation: input.attestation,
        expectedHash: expectedEnvelope,
      }) ?? null;
      if (verified) {
        verifiedExecutorIdentity = requiredString(verified.executorIdentity, "verified_executor_identity", 1, 200);
        verifiedProvenance = verified.verifiedProvenance ?? {
          source: "attestation_verifier",
          origin: input.attestation.origin,
          attestationHash,
        };
        trustLevel = "attested_verified";
        attestation = {
          origin: input.attestation.origin,
          version: input.attestation.version,
          hash: attestationHash,
          signature: input.attestation.signature ?? null,
          payload: input.attestation.payload,
          verified: true,
          reason: "attestation_verified_by_trusted_verifier",
        };
      } else {
        trustLevel = "attested_unverified";
        attestation = {
          origin: input.attestation.origin,
          version: input.attestation.version,
          hash: attestationHash,
          signature: input.attestation.signature ?? null,
          payload: input.attestation.payload,
          verified: false,
          reason: "no_trusted_attestation_verifier_or_signature_invalid",
        };
      }
    }

    // Never elevate client-declared production evidence without verified attestation.
    if (input.evidenceClass === "production" && trustLevel !== "attested_verified") {
      throw new EvidenceError("attestation_required");
    }

    const partial: Omit<EvidenceRecord, "evidenceHash"> = {
      id: this.nextId(),
      artifactId: input.artifactId,
      artifactType: input.artifactType,
      commitSha: input.commitSha,
      artifactHash: input.artifactHash,
      fileHashes: input.fileHashes,
      declaredProvenance,
      verifiedProvenance,
      declaredExecutorIdentity,
      verifiedExecutorIdentity,
      environment: input.environment,
      command: input.command,
      rawResult: input.rawResult,
      evidenceClass: input.evidenceClass,
      createdByActorId,
      createdBySessionId,
      declaredGeneratedBy,
      attestation,
      trustLevel,
      attestationHash,
      metadata: input.metadata ?? null,
      createdAt: now,
    };
    const record: EvidenceRecord = { ...partial, evidenceHash: computeEvidenceHash(partial) };

    try {
      await this.store.transaction(async (tx) => {
        const existing = await tx.findEvidenceByHash(record.evidenceHash);
        if (existing) return;
        await tx.insertEvidence(record);
      });
    } catch (error) {
      if ((error as { code?: string }).code === "unique_violation") {
        const existing = await this.store.transaction((tx) => tx.findEvidenceByHash(record.evidenceHash));
        if (existing) return existing;
        if (record.attestationHash) throw new EvidenceError("attestation_reused");
      }
      throw error;
    }
    const stored = await this.store.transaction((tx) => tx.findEvidenceByHash(record.evidenceHash));
    return stored ?? record;
  }

  async verify(input: VerifyEvidenceInput): Promise<EvidenceVerificationRecord> {
    const evidenceId = requiredString(input.evidenceId, "evidence_id", 1, 200);
    const targetArtifactId = requiredString(input.targetArtifactId, "target_artifact_id", 1, 200);
    const targetCommitSha = requiredString(input.targetCommitSha, "target_commit_sha", 1, 200);
    const verifierActorId = requiredString(input.verifierActorId, "verifier_actor_id", 1, 200);
    const verifierSessionId = requiredString(input.verifierSessionId, "verifier_session_id", 1, 200);
    const verifierVersion = input.verifierVersion
      ? requiredString(input.verifierVersion, "verifier_version", 1, 120)
      : "aee-evidence-verifier-v2";
    if (!isCommitSha(targetCommitSha)) throw new EvidenceError("invalid_request");
    const now = this.now();

    return this.store.transaction(async (tx) => {
      const evidence = await tx.getEvidence(evidenceId);
      if (!evidence) throw new EvidenceError("evidence_not_found");
      const existing = await tx.findEvidenceVerification({
        evidenceId,
        verifierActorId,
        targetArtifactId,
        targetCommitSha,
      });
      if (existing) return existing;

      const evaluation = evaluateEvidence(evidence, {
        artifactId: targetArtifactId,
        commitSha: targetCommitSha,
        verifierActorId,
        verifierSessionId,
        minimumClass: input.minimumClass,
      });
      const record: EvidenceVerificationRecord = {
        id: this.nextId(),
        evidenceId,
        verifierActorId,
        verifierSessionId,
        verifierVersion,
        targetArtifactId,
        targetCommitSha,
        expectedEvidenceHash: evaluation.expectedHash,
        actualEvidenceHash: evaluation.actualHash || evaluation.expectedHash,
        status: evaluation.passed ? "verified" : "rejected",
        checks: {
          ...evaluation.checks,
          eligibleForIndependentProduction: evaluation.eligibleForIndependentProduction,
          trustLevel: evidence.trustLevel,
          attestationHash: evidence.attestationHash,
        },
        reason: evaluation.reason,
        createdAt: now,
      };
      try {
        await tx.insertEvidenceVerification(record);
        return record;
      } catch (error) {
        if ((error as { code?: string }).code === "unique_violation") {
          const raced = await tx.findEvidenceVerification({ evidenceId, verifierActorId, targetArtifactId, targetCommitSha });
          if (raced) return raced;
        }
        throw error;
      }
    });
  }

  async listVerifications(evidenceId: string): Promise<EvidenceVerificationRecord[]> {
    return this.store.transaction((tx) => tx.listEvidenceVerifications(requiredString(evidenceId, "evidence_id", 1, 200)));
  }

  async requireVerified(input: {
    evidenceId: string;
    targetArtifactId: string;
    targetCommitSha: string;
    minimumClass?: EvidenceClass;
  }): Promise<EvidenceVerificationRecord> {
    const record = await this.store.transaction((tx) => tx.findVerifiedEvidence({
      evidenceId: requiredString(input.evidenceId, "evidence_id", 1, 200),
      targetArtifactId: requiredString(input.targetArtifactId, "target_artifact_id", 1, 200),
      targetCommitSha: requiredString(input.targetCommitSha, "target_commit_sha", 1, 200),
      // Independent verification requires trusted attestation; local/untrusted
      // evidence can never satisfy promotion or cycle completion gates.
      minimumClass: input.minimumClass ?? "integration",
    }));
    if (!record) throw new EvidenceError("verification_not_found");
    return record;
  }
}

export function hmacAttestationVerifier(sharedSecret: string): AttestationVerifier {
  return {
    verify: ({ attestation, expectedHash }) => {
      if (!attestation.signature) return null;
      const mac = createHmac("sha256", sharedSecret)
        .update(canonicalJson({ expectedHash, payload: attestation.payload, origin: attestation.origin, version: attestation.version }))
        .digest("hex");
      const a = Buffer.from(mac, "hex");
      const b = Buffer.from(attestation.signature, "hex");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const executor = requiredString((attestation.payload as any).executorIdentity, "attestation_executor_identity", 1, 200);
      return {
        executorIdentity: executor,
        verifiedProvenance: {
          source: "hmac_attestation",
          origin: attestation.origin,
          attestationVersion: attestation.version,
          verified: true,
        },
      };
    },
  };
}
