export interface AuthorizedInferenceIdentity {
  modelRef: string;
  modelSha256: string;
}

export function validateInferenceResultIdentity(
  request: unknown,
  output: unknown,
): { ok: true } | { ok: false; error: string } {
  const req = request as any;
  const result = output as any;
  const authorized = req?.req ?? req;
  const modelRef = typeof result?.modelRef === "string" ? result.modelRef : typeof result?.model_ref === "string" ? result.model_ref : undefined;
  const modelSha256 = typeof result?.modelSha256 === "string" ? result.modelSha256 : typeof result?.model_sha256 === "string" ? result.model_sha256 : undefined;
  const modelRevision = typeof result?.revision === "string" ? result.revision : typeof result?.modelRevision === "string" ? result.modelRevision : undefined;

  // Providers that expose identity must prove it matches the job authorization.
  // Legacy providers that do not expose identity remain compatible until their
  // adapter contract is upgraded; they are never allowed to override the
  // authorized request identity.
  if (modelRef !== undefined && modelRef !== authorized?.modelRef) return { ok: false, error: "result_model_ref_mismatch" };
  if (modelSha256 !== undefined && modelSha256 !== authorized?.modelSha256) return { ok: false, error: "result_model_sha256_mismatch" };
  if (modelRevision !== undefined && modelRevision !== authorized?.modelRevision) return { ok: false, error: "result_model_revision_mismatch" };
  return { ok: true };
}
