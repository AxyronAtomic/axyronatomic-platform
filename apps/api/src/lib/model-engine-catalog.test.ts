import assert from "node:assert/strict";
import test from "node:test";
import { ModelProviderRegistry } from "@axyron/ai-model-engine";
import { createNanoGptCatalogAdapter } from "./model-engine-catalog.ts";

test("NanoGPT catalog bridge preserves premium-only classification and unverified inference state", async () => {
  const adapter = createNanoGptCatalogAdapter([{
    id: "example-model",
    name: "Example Model",
    contextLength: 32768,
    maxOutputTokens: 4096,
    pricing: {
      inputPerMillion: 0.2,
      outputPerMillion: 0.8,
    },
    capabilities: {
      streaming: true,
      tools: true,
    },
  }]);

  const registry = new ModelProviderRegistry();
  registry.register(adapter);
  const catalog = await registry.getCatalog("nanogpt");

  assert.equal(catalog.provider.integrationState, "configured_unverified");
  assert.equal(catalog.models.length, 1);
  assert.equal(catalog.models[0].providerModelId, "example-model");
  assert.deepEqual(catalog.models[0].accessModes, ["premium"]);
  assert.equal(catalog.models[0].freeEvidence, undefined);
  assert.equal(catalog.models[0].pricing?.inputPerMillionTokens, 0.2);
  assert.equal(catalog.models[0].pricing?.outputPerMillionTokens, 0.8);
  assert.equal(catalog.models[0].capabilities.contextWindowTokens, 32768);
  assert.equal(catalog.models[0].capabilities.maxOutputTokens, 4096);
  assert.equal(registry.getVerifiedProvider("nanogpt"), undefined);
});

test("NanoGPT catalog bridge excludes invalid model identifiers", async () => {
  const adapter = createNanoGptCatalogAdapter([
    { id: "", name: "Empty ID" },
    { name: "Missing ID" },
    { id: "valid", name: "Valid" },
  ]);
  const catalog = await adapter.listModels();
  assert.deepEqual(catalog.models.map(model => model.providerModelId), ["valid"]);
});
