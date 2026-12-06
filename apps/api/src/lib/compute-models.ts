export const COMPUTE_MODEL_STATUSES = new Set(["pending_review", "approved", "disabled"]);
export const COMPUTE_MODEL_RUNTIMES = new Set(["llama.cpp", "vllm"]);
export const COMPUTE_MODEL_CAPABILITIES = new Set(["chat", "completion", "embeddings", "tools", "vision"]);

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  if (value !== null && typeof value === "object") return value as T;
  return fallback;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface ComputeModelView {
  id: string;
  name: string;
  version: string;
  license: string;
  licenseUrl: string | null;
  licenseVerified: boolean;
  artifactSha256: string | null;
  sizeBytes: number | null;
  contextLength: number | null;
  minVramMb: number | null;
  runtime: string | null;
  capabilities: string[];
  status: string;
  createdByUserId: string | null;
  approvedByUserId: string | null;
  approvedAtMs: number | null;
  disabledReason: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export function mapComputeModelRow(row: any): ComputeModelView {
  return {
    id: String(row.id),
    name: String(row.name),
    version: String(row.version),
    license: String(row.license),
    licenseUrl: row.license_url ?? null,
    licenseVerified: Number(row.license_verified) === 1,
    artifactSha256: row.artifact_sha256 ?? null,
    sizeBytes: numberOrNull(row.size_bytes),
    contextLength: numberOrNull(row.context_length),
    minVramMb: numberOrNull(row.min_vram_mb),
    runtime: row.runtime ?? null,
    capabilities: parseJson<string[]>(row.capabilities_json, []),
    status: String(row.status),
    createdByUserId: row.created_by_user_id ?? null,
    approvedByUserId: row.approved_by_user_id ?? null,
    approvedAtMs: numberOrNull(row.approved_at_ms),
    disabledReason: row.disabled_reason ?? null,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

/** User-facing catalogue must not expose internal operator identifiers. */
export function publicComputeModel(model: ComputeModelView) {
  return {
    id: model.id,
    name: model.name,
    version: model.version,
    license: model.license,
    licenseUrl: model.licenseUrl,
    licenseVerified: model.licenseVerified,
    artifactSha256: model.artifactSha256,
    sizeBytes: model.sizeBytes,
    contextLength: model.contextLength,
    minVramMb: model.minVramMb,
    runtime: model.runtime,
    capabilities: model.capabilities,
    status: model.status,
    approvedAtMs: model.approvedAtMs,
  };
}
