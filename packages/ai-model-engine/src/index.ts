/**
 * Provider-neutral contracts for AXYRON AI Model Engine.
 *
 * This package deliberately contains no provider credentials, network calls,
 * pricing assumptions, or mock adapters. Concrete adapters are registered by
 * the API only after their integration is implemented and verified.
 */

export const ACCESS_MODES = ["free_shared", "byok", "premium"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export const MODEL_MODALITIES = ["text", "image", "audio", "embedding"] as const;
export type ModelModality = (typeof MODEL_MODALITIES)[number];

export type ProviderIntegrationState =
  | "not_configured"
  | "configured_unverified"
  | "verified"
  | "disabled";

export type ModelAvailability = "available" | "unavailable" | "deprecated";

export interface ModelCapabilities {
  modalities: ModelModality[];
  streaming: boolean;
  toolCalling: boolean;
  vision: boolean;
  jsonMode: boolean;
  contextWindowTokens: number | null;
  maxOutputTokens: number | null;
}

export interface ModelPrice {
  currency: "USD";
  inputPerMillionTokens: number | null;
  outputPerMillionTokens: number | null;
  cacheReadPerMillionTokens?: number | null;
  cacheWritePerMillionTokens?: number | null;
  /** Source/provider price, never the AXYRON customer price. */
  source: "provider_catalog" | "provider_receipt" | "operator_config";
  verifiedAt: string;
}

export interface ModelDescriptor {
  /** Stable AXYRON identifier; do not expose provider secrets or raw account IDs. */
  id: string;
  providerId: string;
  providerModelId: string;
  displayName: string;
  description?: string;
  capabilities: ModelCapabilities;
  availability: ModelAvailability;
  /** Access modes explicitly approved for this model. */
  accessModes: AccessMode[];
  pricing: ModelPrice | null;
  /** Must be evidence-backed before a model is labelled free. */
  freeEvidence?: {
    sourceUrl: string;
    checkedAt: string;
    termsReviewed: boolean;
    limitsReviewed: boolean;
  };
  updatedAt: string;
}

export interface ProviderDescriptor {
  id: string;
  displayName: string;
  integrationState: ProviderIntegrationState;
  supportedAccessModes: AccessMode[];
  /** Provider IDs are identifiers, not arbitrary URLs. */
  documentationUrl?: string;
}

export interface ModelCatalogSnapshot {
  provider: ProviderDescriptor;
  models: ModelDescriptor[];
  fetchedAt: string;
  expiresAt: string;
}

export interface ProviderCredentialReference {
  /** Opaque server-side identifier. Never contains plaintext credentials. */
  credentialId: string;
  /** Ownership is resolved against request.userId on the server, never trusted from the client. */
}

export interface ModelGenerationRequest {
  requestId: string;
  userId: string;
  model: ModelDescriptor;
  accessMode: AccessMode;
  messages: Array<{
    role: "system" | "user" | "assistant" | "tool";
    content: string;
  }>;
  maxOutputTokens: number;
  temperature?: number;
  stream?: boolean;
  credential?: ProviderCredentialReference;
  /** Used for safe deduplication/reconciliation; never a provider API key. */
  idempotencyKey: string;
  timeoutMs: number;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens?: number;
}

export interface ProviderCostReceipt {
  amount: number;
  currency: "USD";
  source: "provider_receipt";
  receiptId?: string;
}

export interface ModelGenerationResult {
  providerId: string;
  providerRequestId?: string;
  modelId: string;
  outputText: string;
  finishReason: "stop" | "length" | "tool_call" | "unknown";
  usage: ModelUsage | null;
  providerCost: ProviderCostReceipt | null;
  completedAt: string;
}

export type ProviderErrorCode =
  | "provider_not_configured"
  | "provider_authentication_failed"
  | "provider_rate_limited"
  | "provider_model_unavailable"
  | "provider_invalid_request"
  | "provider_timeout"
  | "provider_transport_error"
  | "provider_response_invalid"
  | "provider_outcome_unknown"
  | "provider_budget_exceeded"
  | "provider_unsupported_capability";

export class ModelEngineError extends Error {
  readonly code: ProviderErrorCode;
  readonly retryable: boolean;
  readonly outcomeUnknown: boolean;
  readonly providerId?: string;
  readonly providerRequestId?: string;

  constructor(
    code: ProviderErrorCode,
    options: {
      message?: string;
      retryable?: boolean;
      outcomeUnknown?: boolean;
      providerId?: string;
      providerRequestId?: string;
    } = {},
  ) {
    super(options.message ?? code);
    this.name = "ModelEngineError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.outcomeUnknown = options.outcomeUnknown ?? code === "provider_outcome_unknown";
    this.providerId = options.providerId;
    this.providerRequestId = options.providerRequestId;
  }
}

export interface ModelCatalogAdapter {
  readonly descriptor: ProviderDescriptor;
  listModels(): Promise<ModelCatalogSnapshot>;
}

export interface ModelProviderAdapter extends ModelCatalogAdapter {
  validateCredential?(credential: ProviderCredentialReference): Promise<{
    valid: boolean;
    accountLabel?: string;
    checkedAt: string;
  }>;
  generate(request: ModelGenerationRequest): Promise<ModelGenerationResult>;
}

/**
 * In-memory registry for already-constructed adapters. It is intentionally
 * not a discovery mechanism: unregistered or unverified providers stay absent.
 */
export class ModelProviderRegistry {
  private readonly adapters = new Map<string, ModelCatalogAdapter>();

  register(adapter: ModelCatalogAdapter): void {
    const id = adapter.descriptor.id.trim();
    if (!id) throw new ModelEngineError("provider_response_invalid", { message: "provider_id_required" });
    if (this.adapters.has(id)) {
      throw new ModelEngineError("provider_response_invalid", { message: "provider_already_registered" });
    }
    this.adapters.set(id, adapter);
  }

  get(providerId: string): ModelCatalogAdapter | undefined {
    return this.adapters.get(providerId);
  }

  getVerifiedProvider(providerId: string): ModelProviderAdapter | undefined {
    const adapter = this.adapters.get(providerId);
    if (!adapter || adapter.descriptor.integrationState !== "verified" || typeof (adapter as Partial<ModelProviderAdapter>).generate !== "function") {
      return undefined;
    }
    return adapter as ModelProviderAdapter;
  }

  list(): ProviderDescriptor[] {
    return [...this.adapters.values()].map(adapter => ({ ...adapter.descriptor }));
  }

  async getCatalog(providerId: string): Promise<ModelCatalogSnapshot> {
    const adapter = this.get(providerId);
    if (!adapter) {
      throw new ModelEngineError("provider_not_configured", { providerId });
    }
    if (adapter.descriptor.integrationState === "not_configured" || adapter.descriptor.integrationState === "disabled") {
      throw new ModelEngineError("provider_not_configured", { providerId });
    }
    const snapshot = await adapter.listModels();
    if (!isValidCatalogSnapshot(snapshot, providerId)
      || snapshot.provider.integrationState !== adapter.descriptor.integrationState
      || snapshot.provider.supportedAccessModes.length !== adapter.descriptor.supportedAccessModes.length
      || snapshot.provider.supportedAccessModes.some(mode => !adapter.descriptor.supportedAccessModes.includes(mode))) {
      throw new ModelEngineError("provider_response_invalid", { providerId });
    }
    return snapshot;
  }
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function isValidCatalogSnapshot(
  snapshot: ModelCatalogSnapshot,
  expectedProviderId: string,
): boolean {
  if (!snapshot || !snapshot.provider || snapshot.provider.id !== expectedProviderId) return false;
  if (!Array.isArray(snapshot.provider.supportedAccessModes)
    || snapshot.provider.supportedAccessModes.some(mode => !ACCESS_MODES.includes(mode))) return false;
  if (!Array.isArray(snapshot.models) || !isValidTimestamp(snapshot.fetchedAt) || !isValidTimestamp(snapshot.expiresAt)) return false;
  if (Date.parse(snapshot.expiresAt) <= Date.parse(snapshot.fetchedAt)) return false;
  const ids = new Set<string>();
  for (const model of snapshot.models) {
    if (!model || typeof model.id !== "string" || !model.id.trim() || ids.has(model.id)) return false;
    ids.add(model.id);
    if (model.providerId !== expectedProviderId || typeof model.providerModelId !== "string" || !model.providerModelId.trim()) return false;
    if (typeof model.displayName !== "string" || !model.displayName.trim()) return false;
    if (!Array.isArray(model.accessModes) || !Array.isArray(model.capabilities?.modalities)) return false;
    if (model.accessModes.some(mode => !ACCESS_MODES.includes(mode)
      || !snapshot.provider.supportedAccessModes.includes(mode))) return false;
    if (model.capabilities.modalities.some(modality => !MODEL_MODALITIES.includes(modality))) return false;
    if (!["available", "unavailable", "deprecated"].includes(model.availability)) return false;
    const limits = [model.capabilities.contextWindowTokens, model.capabilities.maxOutputTokens];
    if (limits.some(value => value !== null && (!Number.isSafeInteger(value) || value < 1))) return false;
    if (model.pricing) {
      if (model.pricing.currency !== "USD" || !isValidTimestamp(model.pricing.verifiedAt)) return false;
      const prices = [model.pricing.inputPerMillionTokens, model.pricing.outputPerMillionTokens,
        model.pricing.cacheReadPerMillionTokens, model.pricing.cacheWritePerMillionTokens];
      if (prices.some(value => value !== undefined && value !== null && (!Number.isFinite(value) || value < 0))) return false;
    }
  }
  return true;
}

export function isModelEligibleForAccessMode(
  model: ModelDescriptor,
  accessMode: AccessMode,
): boolean {
  if (model.availability !== "available" || !model.accessModes.includes(accessMode)) return false;
  if (accessMode === "free_shared") {
    const evidence = model.freeEvidence;
    return Boolean(
      evidence?.sourceUrl &&
      evidence.checkedAt &&
      evidence.termsReviewed &&
      evidence.limitsReviewed &&
      model.pricing &&
      model.pricing.currency === "USD" &&
      model.pricing.inputPerMillionTokens === 0 &&
      model.pricing.outputPerMillionTokens === 0
    );
  }
  if (accessMode === "byok") return true;
  return model.pricing !== null;
}

export {
  ModelRoutingError,
  resolveModelRoute,
  type ModelRoutingDeps,
  type ModelRoutingErrorCode,
  type ModelRoutingErrorStatus,
  type ModelRoutingFlags,
  type ModelRoutingInput,
  type ResolvedModelRoute,
} from "./router.ts";

export function validateGenerationRequest(request: ModelGenerationRequest): void {
  if (!request.requestId.trim() || !request.userId.trim() || !request.idempotencyKey.trim()) {
    throw new ModelEngineError("provider_invalid_request", { message: "request_identity_required" });
  }
  if (!Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1) {
    throw new ModelEngineError("provider_invalid_request", { message: "max_output_tokens_invalid" });
  }
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 120_000) {
    throw new ModelEngineError("provider_invalid_request", { message: "timeout_invalid" });
  }
  if (!request.messages.length || request.messages.some(message => typeof message.content !== "string")) {
    throw new ModelEngineError("provider_invalid_request", { message: "messages_invalid" });
  }
  if (request.accessMode === "byok" && !request.credential?.credentialId.trim()) {
    throw new ModelEngineError("provider_authentication_failed", { message: "byok_credential_required" });
  }
  if (request.accessMode !== "byok" && request.credential) {
    throw new ModelEngineError("provider_invalid_request", { message: "credential_not_allowed_for_access_mode" });
  }
  if (!isModelEligibleForAccessMode(request.model, request.accessMode)) {
    throw new ModelEngineError("provider_model_unavailable", { providerId: request.model.providerId });
  }
}
