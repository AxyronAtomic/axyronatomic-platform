import { randomUUID } from "node:crypto";
import type {
  EvidenceClass,
  EvidenceRecord,
  EvidenceVerificationRecord,
  GovernanceStore,
} from "@axyron/aee-contracts";
import { hashCanonical, isCommitSha, isHex64, requiredString } from "../governance/canonical.ts";

export type EvidenceErrorCode =
  | "invalid_request"
  | "evidence_not_found"
  | "evidence_hash_mismatch"
  | "evidence_incomplete"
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

export interface CreateEvidenceInput {
  artifactId: string;
  artifactType: string;
  commitSha: string;
  artifactHash: string;
  fileHashes: Record<string, string>;
  provenance: Record<string, unknown>;
  executorIdentity: string;
  environment: Record<string, unknown>;
  command: string;
  rawResult: Record<string, unknown>;
  evidenceClass: EvidenceClass;
  generatedBy: string;
  metadata?: Record<string, unknown> | null;
}

export interface VerifyEvidenceInput {
  evidenceId: string;
  targetArtifactId: string;
  targetCommitSha: string;
  verifierIdentity: string;
  verifierVersion?: string;
  minimumClass?: EvidenceClass;
}

const CLASS_RANK: Record<EvidenceClass, number> = { unit: 0, integration: 1, production: 2 };

function nonEmptyObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new EvidenceError("evidence_incomplete");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) throw new EvidenceError("evidence_incomplete");
  return value as Record<string, unknown>;
}

function validateCreate(input: CreateEvidenceInput): void {
  requiredString(input.artifactId, "artifact_id", 1, 200);
  requiredString(input.artifactType, "artifact_type", 1, 120);
  if (!isCommitSha(input.commitSha)) throw new EvidenceError("invalid_request");
  if (!isHex64(input.artifactHash)) throw new EvidenceError("invalid_request");
  const files = nonEmptyObject(input.fileHashes, "file_hashes");
  if (Object.keys(files).length === 0) throw new EvidenceError("evidence_incomplete");
  for (const [name, hash] of Object.entries(files)) {
    requiredString(name, "file_name", 1, 500);
    if (typeof hash !== "string" || !isHex64(hash)) throw new EvidenceError("invalid_request");
  }
  nonEmptyObject(input.provenance, "provenance");
  nonEmptyObject(input.environment, "environment");
  requiredString(input.executorIdentity, "executor_identity", 1, 200);
  requiredString(input.command, "command", 1, 4000);
  const result = nonEmptyObject(input.rawResult, "raw_result");
  if (typeof result.passed !== "boolean" && typeof result.status !== "string") {
    throw new EvidenceError("evidence_incomplete");
  }
  if (!["unit", "integration", "production"].includes(input.evidenceClass)) throw new EvidenceError("invalid_request");
  requiredString(input.generatedBy, "generated_by", 1, 200);
}

export function computeEvidenceHash(record: Omit<EvidenceRecord, "evidenceHash">): string {
  return hashCanonical({
    id: record.id,
    artifactId: record.artifactId,
    artifactType: record.artifactType,
    commitSha: record.commitSha,
    artifactHash: record.artifactHash,
    fileHashes: record.fileHashes,
    provenance: record.provenance,
    executorIdentity: record.executorIdentity,
    environment: record.environment,
    command: record.command,
    rawResult: record.rawResult,
    evidenceClass: record.evidenceClass,
    generatedBy: record.generatedBy,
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
}

/**
 * Pure, side-effect-free verification. The verifier must be independent from
 * both the evidence generator and the recorded executor.
 */
export function evaluateEvidence(evidence: EvidenceRecord, target: {
  artifactId: string;
  commitSha: string;
  verifierIdentity: string;
  minimumClass?: EvidenceClass;
}): EvidenceCheckResult {
  const checks: Record<string, unknown> = {};
  const fail = (reason: string) => ({ passed: false, reason, checks, expectedHash: evidence.evidenceHash, actualHash: "" });
  const expectedHash = computeEvidenceHash({
    id: evidence.id,
    artifactId: evidence.artifactId,
    artifactType: evidence.artifactType,
    commitSha: evidence.commitSha,
    artifactHash: evidence.artifactHash,
    fileHashes: evidence.fileHashes,
    provenance: evidence.provenance,
    executorIdentity: evidence.executorIdentity,
    environment: evidence.environment,
    command: evidence.command,
    rawResult: evidence.rawResult,
    evidenceClass: evidence.evidenceClass,
    generatedBy: evidence.generatedBy,
    metadata: evidence.metadata,
    createdAt: evidence.createdAt,
  }) as string;
  checks.independentVerifier = target.verifierIdentity !== evidence.generatedBy
    && target.verifierIdentity !== evidence.executorIdentity;
  if (!checks.independentVerifier) return { ...fail("verifier_not_independent"), actualHash: expectedHash };
  checks.artifactMatch = target.artifactId === evidence.artifactId;
  if (!checks.artifactMatch) return { ...fail("artifact_identity_mismatch"), actualHash: expectedHash };
  checks.commitMatch = target.commitSha === evidence.commitSha;
  if (!checks.commitMatch) return { ...fail("commit_sha_mismatch"), actualHash: expectedHash };
  checks.artifactHashValid = isHex64(evidence.artifactHash);
  if (!checks.artifactHashValid) return { ...fail("artifact_hash_invalid"), actualHash: expectedHash };
  checks.commitShaValid = isCommitSha(evidence.commitSha);
  if (!checks.commitShaValid) return { ...fail("commit_sha_invalid"), actualHash: expectedHash };
  checks.fileHashesPresent = Object.keys(evidence.fileHashes).length > 0
    && Object.values(evidence.fileHashes).every((hash) => typeof hash === "string" && isHex64(hash));
  if (!checks.fileHashesPresent) return { ...fail("file_hashes_invalid"), actualHash: expectedHash };
  checks.provenancePresent = Object.keys(evidence.provenance).length > 0;
  if (!checks.provenancePresent) return { ...fail("provenance_missing"), actualHash: expectedHash };
  checks.executorPresent = typeof evidence.executorIdentity === "string" && evidence.executorIdentity.length > 0;
  if (!checks.executorPresent) return { ...fail("executor_identity_missing"), actualHash: expectedHash };
  checks.environmentPresent = Object.keys(evidence.environment).length > 0;
  if (!checks.environmentPresent) return { ...fail("environment_missing"), actualHash: expectedHash };
  checks.commandPresent = typeof evidence.command === "string" && evidence.command.length > 0;
  if (!checks.commandPresent) return { ...fail("command_missing"), actualHash: expectedHash };
  checks.resultPresent = Object.keys(evidence.rawResult).length > 0
    && (typeof evidence.rawResult.passed === "boolean" || typeof evidence.rawResult.status === "string");
  if (!checks.resultPresent) return { ...fail("original_result_missing"), actualHash: expectedHash };
  checks.timestampValid = evidence.createdAt instanceof Date && Number.isFinite(evidence.createdAt.getTime());
  if (!checks.timestampValid) return { ...fail("timestamp_invalid"), actualHash: expectedHash };
  checks.classAllowed = target.minimumClass === undefined
    || CLASS_RANK[evidence.evidenceClass] >= CLASS_RANK[target.minimumClass];
  if (!checks.classAllowed) return { ...fail("evidence_class_below_required_minimum"), actualHash: expectedHash };
  checks.hashMatch = evidence.evidenceHash === expectedHash;
  if (!checks.hashMatch) return { ...fail("evidence_hash_mismatch"), actualHash: expectedHash };
  return { passed: true, reason: "independent_verification_passed", checks, expectedHash, actualHash: expectedHash };
}

export interface EvidenceServiceOptions {
  now?: () => Date;
  nextId?: () => string;
}

export class EvidenceService {
  private readonly now: () => Date;
  private readonly nextId: () => string;

  constructor(private readonly store: GovernanceStore, options: EvidenceServiceOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.nextId = options.nextId ?? (() => randomUUID());
  }

  async create(input: CreateEvidenceInput): Promise<EvidenceRecord> {
    validateCreate(input);
    const now = this.now();
    const partial: Omit<EvidenceRecord, "evidenceHash"> = {
      id: this.nextId(),
      artifactId: input.artifactId,
      artifactType: input.artifactType,
      commitSha: input.commitSha,
      artifactHash: input.artifactHash,
      fileHashes: input.fileHashes,
      provenance: input.provenance,
      executorIdentity: input.executorIdentity,
      environment: input.environment,
      command: input.command,
      rawResult: input.rawResult,
      evidenceClass: input.evidenceClass,
      generatedBy: input.generatedBy,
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
      }
      throw error;
    }
    return record;
  }

  async verify(input: VerifyEvidenceInput): Promise<EvidenceVerificationRecord> {
    const evidenceId = requiredString(input.evidenceId, "evidence_id", 1, 200);
    const targetArtifactId = requiredString(input.targetArtifactId, "target_artifact_id", 1, 200);
    const targetCommitSha = requiredString(input.targetCommitSha, "target_commit_sha", 1, 200);
    const verifierIdentity = requiredString(input.verifierIdentity, "verifier_identity", 1, 200);
    const verifierVersion = input.verifierVersion
      ? requiredString(input.verifierVersion, "verifier_version", 1, 120)
      : "aee-evidence-verifier-v1";
    if (!isCommitSha(targetCommitSha)) throw new EvidenceError("invalid_request");
    const now = this.now();

    return this.store.transaction(async (tx) => {
      const evidence = await tx.getEvidence(evidenceId);
      if (!evidence) throw new EvidenceError("evidence_not_found");
      const existing = (await tx.listEvidenceVerifications(evidenceId)).find((entry) =>
        entry.verifierIdentity === verifierIdentity
        && entry.targetArtifactId === targetArtifactId
        && entry.targetCommitSha === targetCommitSha);
      if (existing) return existing;

      const evaluation = evaluateEvidence(evidence, {
        artifactId: targetArtifactId,
        commitSha: targetCommitSha,
        verifierIdentity,
        minimumClass: input.minimumClass,
      });
      const record: EvidenceVerificationRecord = {
        id: this.nextId(),
        evidenceId,
        verifierIdentity,
        verifierVersion,
        targetArtifactId,
        targetCommitSha,
        expectedEvidenceHash: evaluation.expectedHash,
        actualEvidenceHash: evaluation.actualHash || evaluation.expectedHash,
        status: evaluation.passed ? "verified" : "rejected",
        checks: evaluation.checks,
        reason: evaluation.reason,
        createdAt: now,
      };
      await tx.insertEvidenceVerification(record);
      return record;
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
      minimumClass: input.minimumClass ?? "integration",
    }));
    if (!record) throw new EvidenceError("verification_not_found");
    return record;
  }
}
