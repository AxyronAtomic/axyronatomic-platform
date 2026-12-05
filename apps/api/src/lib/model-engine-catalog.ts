import {
  ModelProviderRegistry,
  type ModelCatalogAdapter,
  type ModelCatalogSnapshot,
  type ModelDescriptor,
} from "@axyron/ai-model-engine";

function positiveInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function finiteNonNegative(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/**
 * Bridges the existing NanoGPT catalog into the provider-neutral catalog.
 * It intentionally does not implement inference: paid execution and credit
 * settlement remain owned by the existing chat/NanoGPT path.
 */
export function createNanoGptCatalogAdapter(models: any[]): ModelCatalogAdapter {
  const descriptor: ModelCatalogAdapter["descriptor"] = {
    id: "nanogpt",
    displayName: "NanoGPT",
    integrationState: "configured_unverified" as const,
    supportedAccessModes: ["premium"],
  };

  return {
    descriptor,
    async listModels(): Promise<ModelCatalogSnapshot> {
      const now = new Date();
      const fetchedAt = now.toISOString();
      const expiresAt = new Date(now.getTime() + 60_000).toISOString();
      const normalized: ModelDescriptor[] = models
        .filter(model => model && typeof model.id === "string" && model.id.trim())
        .map(model => {
          const rawPricing = model.pricing && typeof model.pricing === "object" ? model.pricing : null;
          const pricing = rawPricing ? {
            currency: "USD" as const,
            inputPerMillionTokens: finiteNonNegative(rawPricing.inputPerMillion),
            outputPerMillionTokens: finiteNonNegative(rawPricing.outputPerMillion),
            source: "provider_catalog" as const,
            verifiedAt: fetchedAt,
          } : null;
          const capabilities = model.capabilities && typeof model.capabilities === "object"
            ? model.capabilities
            : {};
          return {
            id: "nanogpt:" + model.id,
            providerId: "nanogpt",
            providerModelId: model.id,
            displayName: typeof model.name === "string" && model.name.trim() ? model.name : model.id,
            capabilities: {
              modalities: ["text"] as ModelDescriptor["capabilities"]["modalities"],
              streaming: capabilities.streaming === true,
              toolCalling: capabilities.toolCalling === true || capabilities.tools === true,
              vision: capabilities.vision === true,
              jsonMode: capabilities.jsonMode === true || capabilities.json_mode === true,
              contextWindowTokens: positiveInteger(model.contextLength),
              maxOutputTokens: positiveInteger(model.maxOutputTokens),
            },
            availability: "available" as const,
            accessModes: ["premium"] as ModelDescriptor["accessModes"],
            pricing,
            updatedAt: fetchedAt,
          };
        });
      return { provider: descriptor, models: normalized, fetchedAt, expiresAt };
    },
  };
}

export async function getNanoGptEngineCatalog(models: any[]): Promise<ModelCatalogSnapshot> {
  const registry = new ModelProviderRegistry();
  registry.register(createNanoGptCatalogAdapter(models));
  return registry.getCatalog("nanogpt");
}
