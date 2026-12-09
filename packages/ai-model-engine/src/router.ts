/**
 * Pure, deterministic access-mode routing for the AI Model Engine.
 *
 * This module performs no I/O, reads no environment variables, resolves no
 * credentials and never falls back to a different access mode. It is a
 * fail-closed decision function over descriptors that the API has already
 * loaded, so that every caller (chat, API, workers) applies the same rules.
 */

import {
  ACCESS_MODES,
  isModelEligibleForAccessMode,
  type AccessMode,
  type ModelDescriptor,
  type ProviderDescriptor,
} from "./index.ts";

export type ModelRoutingErrorCode =
  | "model_engine_disabled"
  | "free_disabled"
  | "byok_disabled"
  | "invalid_access_mode"
  | "model_not_available"
  | "model_not_eligible_for_mode"
  | "provider_not_configured"
  | "byok_credential_required"
  | "credential_not_allowed_for_access_mode"
  | "free_quota_policy_unavailable";

/** HTTP status the API layer may map directly; never inferred by the caller. */
export type ModelRoutingErrorStatus = 400 | 403 | 409 | 503;

const ROUTING_ERROR_STATUS: Record<ModelRoutingErrorCode, ModelRoutingErrorStatus> = {
  model_engine_disabled: 503,
  free_disabled: 503,
  byok_disabled: 503,
  invalid_access_mode: 400,
  model_not_available: 409,
  model_not_eligible_for_mode: 403,
  provider_not_configured: 503,
  byok_credential_required: 400,
  credential_not_allowed_for_access_mode: 400,
  free_quota_policy_unavailable: 503,
};

/**
 * Sanitized, static messages. Request input (model IDs, provider IDs,
 * credential references) is deliberately never interpolated so that routing
 * failures cannot echo operator or user data back to the caller.
 */
const ROUTING_ERROR_MESSAGES: Record<ModelRoutingErrorCode, string> = {
  model_engine_disabled: "model_engine_disabled",
  free_disabled: "free_access_disabled",
  byok_disabled: "byok_access_disabled",
  invalid_access_mode: "invalid_access_mode",
  model_not_available: "model_not_available",
  model_not_eligible_for_mode: "model_not_eligible_for_access_mode",
  provider_not_configured: "provider_not_configured",
  byok_credential_required: "byok_credential_required",
  credential_not_allowed_for_access_mode: "credential_not_allowed_for_access_mode",
  free_quota_policy_unavailable: "free_quota_policy_unavailable",
};

export class ModelRoutingError extends Error {
  readonly code: ModelRoutingErrorCode;
  readonly status: ModelRoutingErrorStatus;

  constructor(code: ModelRoutingErrorCode, message?: string) {
    super(message ?? ROUTING_ERROR_MESSAGES[code]);
    this.name = "ModelRoutingError";
    this.code = code;
    this.status = ROUTING_ERROR_STATUS[code];
  }
}

export interface ModelRoutingFlags {
  modelEngineEnabled: boolean;
  byokEnabled: boolean;
  freeEnabled: boolean;
}

export interface ModelRoutingInput {
  accessMode: AccessMode;
  /** Model identifier requested by the caller; must identify `model`. */
  modelId: string;
  /** Opaque server-side credential reference; never a plaintext key. */
  credentialId?: string;
  provider: ProviderDescriptor;
  model: ModelDescriptor;
  /** Result of the already-performed provider verification (registry lookup). */
  providerVerified: boolean;
  flags: ModelRoutingFlags;
  /** True only when a free-tier quota policy is loaded and enforceable. */
  freePolicyAvailable: boolean;
}

export interface ModelRoutingDeps {
  /**
   * Injectable eligibility predicate. Defaults to the package-wide rule so the
   * router stays pure and single-sourced; overrides exist for composition and
   * tests only, never to relax the default policy.
   */
  isEligible?: (model: ModelDescriptor, accessMode: AccessMode) => boolean;
}

export interface ResolvedModelRoute {
  /** Always identical to the requested access mode. No silent fallback. */
  mode: AccessMode;
  providerId: string;
  modelId: string;
  requiresCredential: boolean;
}

function isAccessMode(value: unknown): value is AccessMode {
  return typeof value === "string" && (ACCESS_MODES as readonly string[]).includes(value);
}

function hasCredentialReference(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/**
 * Resolves the single allowed route for a request, or throws.
 *
 * Rule order is part of the contract and is enforced fail-closed:
 * 1. feature flags (master, free, BYOK) — premium is only gated by the master flag
 * 2. access-mode validity
 * 3. model identity/availability against the supplied provider
 * 4. the model explicitly lists the requested access mode
 * 5. full eligibility for that mode (free evidence + zero price, premium price)
 * 6. provider verification (flag and descriptor state must both agree)
 * 7. credential presence/absence for the requested mode
 * 8. a loaded free-tier quota policy when free access is requested
 */
export function resolveModelRoute(
  input: ModelRoutingInput,
  deps: ModelRoutingDeps = {},
): ResolvedModelRoute {
  const isEligible = deps.isEligible ?? isModelEligibleForAccessMode;
  const { accessMode, flags } = input;

  // 1. Global and per-mode feature flags (premium has no new flag).
  if (flags?.modelEngineEnabled !== true) {
    throw new ModelRoutingError("model_engine_disabled");
  }
  if (accessMode === "free_shared" && flags.freeEnabled !== true) {
    throw new ModelRoutingError("free_disabled");
  }
  if (accessMode === "byok" && flags.byokEnabled !== true) {
    throw new ModelRoutingError("byok_disabled");
  }

  // 2. Reject anything that is not a known access mode.
  if (!isAccessMode(accessMode)) {
    throw new ModelRoutingError("invalid_access_mode");
  }

  const { model, provider } = input;
  if (!model || !provider) {
    throw new ModelRoutingError("model_not_available");
  }

  // 3. The requested model must be this descriptor, from this provider, and available.
  if (typeof input.modelId !== "string" || !input.modelId.trim() || input.modelId !== model.id) {
    throw new ModelRoutingError("model_not_available");
  }
  if (model.providerId !== provider.id || model.availability !== "available") {
    throw new ModelRoutingError("model_not_available");
  }

  // 4. The model must explicitly approve the requested mode.
  if (!Array.isArray(model.accessModes) || !model.accessModes.includes(accessMode)) {
    throw new ModelRoutingError("model_not_eligible_for_mode");
  }

  // 5. Full eligibility: free evidence + zero price, premium price present.
  if (!isEligible(model, accessMode)) {
    throw new ModelRoutingError("model_not_eligible_for_mode");
  }

  // 6. Provider must be verified in both the decision input and the descriptor.
  if (input.providerVerified !== true || provider.integrationState !== "verified") {
    throw new ModelRoutingError("provider_not_configured");
  }

  // 7. BYOK requires a credential reference; other modes must not carry one.
  if (accessMode === "byok") {
    if (typeof input.credentialId !== "string" || !input.credentialId.trim()) {
      throw new ModelRoutingError("byok_credential_required");
    }
  } else if (hasCredentialReference(input.credentialId)) {
    throw new ModelRoutingError("credential_not_allowed_for_access_mode");
  }

  // 8. Free access is only routable when a quota policy is available.
  if (accessMode === "free_shared" && input.freePolicyAvailable !== true) {
    throw new ModelRoutingError("free_quota_policy_unavailable");
  }

  return {
    mode: accessMode,
    providerId: provider.id,
    modelId: model.id,
    requiresCredential: accessMode === "byok",
  };
}
