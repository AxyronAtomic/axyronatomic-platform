export interface VerifiedRuntimeModel {
  ref?: string;
  revision?: string;
  sha256?: string;
}

export interface GeneratedModelIdentity {
  model_ref?: string;
  revision?: string;
  model_sha256?: string;
}

/**
 * Reject generation metadata that contradicts the model verified by /ready.
 * Missing generation metadata is filled from the verified runtime identity by
 * the caller; it is never treated as a new source of truth.
 */
export function assertGeneratedModelIdentity(
  verified: VerifiedRuntimeModel,
  generated: GeneratedModelIdentity,
): void {
  if (generated.model_ref !== undefined && generated.model_ref !== verified.ref) {
    throw new Error("runtime_result_model_ref_mismatch");
  }
  if (generated.model_sha256 !== undefined && generated.model_sha256 !== verified.sha256) {
    throw new Error("runtime_result_model_sha256_mismatch");
  }
  if (generated.revision !== undefined && generated.revision !== verified.revision) {
    throw new Error("runtime_result_model_revision_mismatch");
  }
}

/** Require a complete immutable model identity before any inference is executed. */
export function assertVerifiedRuntimeModel(
  expected: { modelRef?: unknown; modelRevision?: unknown; modelSha256?: unknown },
  actual: VerifiedRuntimeModel,
): void {
  if (typeof expected.modelRef !== "string" || !expected.modelRef.trim()
    || typeof expected.modelRevision !== "string" || !expected.modelRevision.trim()
    || typeof expected.modelSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expected.modelSha256)) {
    throw new Error("inference_job_model_identity_incomplete");
  }
  if (typeof actual.ref !== "string" || !actual.ref.trim()
    || typeof actual.revision !== "string" || !actual.revision.trim()
    || typeof actual.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(actual.sha256)) {
    throw new Error("runtime_model_identity_incomplete");
  }
  if (actual.ref !== expected.modelRef) throw new Error("runtime_model_ref_mismatch");
  if (actual.revision !== expected.modelRevision) throw new Error("runtime_model_revision_mismatch");
  if (actual.sha256.toLowerCase() !== expected.modelSha256.toLowerCase()) throw new Error("runtime_model_sha256_mismatch");
}
