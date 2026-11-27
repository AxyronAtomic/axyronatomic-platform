import { createHash } from "node:crypto";

const CANONICAL_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
const CANONICAL_MODEL_REVISION = "main";
const CANONICAL_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
const CANONICAL_MODEL_FORMAT = "pytorch-native-checkpoint";
const CANONICAL_MODEL_RUNTIME = "atomic-native-checkpoint";

export type AuthorizedModelConfig = {
  ref: string;
  revision: string;
  format: string;
  runtime: string;
  sha256?: string;
  contextLength: number;
  maxTokens: number;
};

function envInt(name: string, fallback: number, env: Record<string, string | undefined>): number {
  const raw = env[name];
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

export function getAuthorizedModelConfig(
  env: Record<string, string | undefined> = process.env,
): AuthorizedModelConfig {
  return {
    ref: env.AXYRON_AUTHORIZED_MODEL_REF || CANONICAL_MODEL_REF,
    revision: env.AXYRON_MODEL_REVISION || CANONICAL_MODEL_REVISION,
    format: env.AXYRON_MODEL_FORMAT || CANONICAL_MODEL_FORMAT,
    runtime: env.AXYRON_MODEL_RUNTIME || CANONICAL_MODEL_RUNTIME,
    sha256: env.AXYRON_AUTHORIZED_MODEL_SHA256 || CANONICAL_MODEL_SHA256,
    contextLength: envInt("AXYRON_MODEL_CONTEXT_LENGTH", 2048, env),
    maxTokens: envInt("MAX_TOKENS_HARD", 256, env),
  };
}

export function validateAuthorizedModelConfig(config = getAuthorizedModelConfig(), production = /^(production|prod)$/i.test(process.env.APP_ENV || process.env.NODE_ENV || "")): string | null {
  if (config.ref !== CANONICAL_MODEL_REF) return "unauthorized_model_ref";
  if (!/^[A-Za-z0-9._/-]{1,128}$/.test(config.revision)) return "invalid_model_revision";
  if (production && !/^[a-f0-9]{40}$/i.test(config.revision)) return "immutable_model_revision_required";
  if (config.format !== CANONICAL_MODEL_FORMAT) return "unsupported_model_format";
  if (config.runtime !== CANONICAL_MODEL_RUNTIME) return "unsupported_model_runtime";
  if (!config.sha256 && production) return "authorized_model_sha256_required";
  if (config.sha256 && !/^[a-f0-9]{64}$/i.test(config.sha256)) return "invalid_model_sha256";
  if (config.sha256?.toLowerCase() !== CANONICAL_MODEL_SHA256) return "unauthorized_model_checkpoint_sha256";
  if (config.contextLength > 2048) return "model_context_exceeds_current_native_limit";
  if (config.maxTokens > 256) return "max_tokens_exceeds_native_runtime_limit";
  return null;
}

export function modelArtifactSummary(config = getAuthorizedModelConfig()) {
  const validationError = validateAuthorizedModelConfig(config);
  return {
    ref: config.ref,
    revision: config.revision,
    format: config.format,
    runtime: config.runtime,
    sha256Configured: Boolean(config.sha256),
    contextLength: config.contextLength,
    maxTokens: config.maxTokens,
    artifact: config.ref === CANONICAL_MODEL_REF && config.sha256 === CANONICAL_MODEL_SHA256 ? "native_checkpoint_integrity_pinned" : "unrecognized",
    validation: validationError ? "invalid" : "valid",
    validationError,
    // Stable identity for logs/metrics without exposing credentials.
    configFingerprint: createHash("sha256")
      .update(JSON.stringify({ ref: config.ref, revision: config.revision, format: config.format, runtime: config.runtime, contextLength: config.contextLength }))
      .digest("hex"),
  };
}
