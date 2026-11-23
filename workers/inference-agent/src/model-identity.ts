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
