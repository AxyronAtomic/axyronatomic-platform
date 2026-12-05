import assert from "node:assert/strict";
import test from "node:test";
import {
  isModelEligibleForAccessMode,
  ModelEngineError,
  validateGenerationRequest,
  type ModelDescriptor,
  type ModelGenerationRequest,
} from "./index.ts";

const model: ModelDescriptor = {
  id: "provider:model",
  providerId: "provider",
  providerModelId: "model",
  displayName: "Test model",
  capabilities: {
    modalities: ["text"],
    streaming: false,
    toolCalling: false,
    vision: false,
    jsonMode: false,
    contextWindowTokens: 8192,
    maxOutputTokens: 1024,
  },
  availability: "available",
  accessModes: ["free_shared", "byok", "premium"],
  pricing: {
    currency: "USD",
    inputPerMillionTokens: 0,
    outputPerMillionTokens: 0,
    source: "operator_config",
    verifiedAt: "2026-12-05T00:00:00.000Z",
  },
  freeEvidence: {
    sourceUrl: "https://provider.example/pricing",
    checkedAt: "2026-12-05T00:00:00.000Z",
    termsReviewed: true,
    limitsReviewed: true,
  },
  updatedAt: "2026-12-05T00:00:00.000Z",
};

function request(overrides: Partial<ModelGenerationRequest> = {}): ModelGenerationRequest {
  return {
    requestId: "request-1",
    userId: "user-1",
    model,
    accessMode: "free_shared",
    messages: [{ role: "user", content: "hello" }],
    maxOutputTokens: 128,
    idempotencyKey: "idempotency-1",
    timeoutMs: 10_000,
    ...overrides,
  };
}

test("free-shared eligibility requires explicit zero-price and terms evidence", () => {
  assert.equal(isModelEligibleForAccessMode(model, "free_shared"), true);
  assert.equal(isModelEligibleForAccessMode({
    ...model,
    freeEvidence: { ...model.freeEvidence!, termsReviewed: false },
  }, "free_shared"), false);
  assert.equal(isModelEligibleForAccessMode({
    ...model,
    pricing: { ...model.pricing!, inputPerMillionTokens: 0.01 },
  }, "free_shared"), false);
});

test("BYOK requests require an opaque credential reference", () => {
  assert.throws(
    () => validateGenerationRequest(request({ accessMode: "byok" })),
    (error: unknown) => error instanceof ModelEngineError && error.code === "provider_authentication_failed",
  );
  assert.doesNotThrow(() => validateGenerationRequest(request({
    accessMode: "byok",
    credential: { credentialId: "credential-1", ownerUserId: "user-1" },
  })));
});

test("non-BYOK requests reject credential references", () => {
  assert.throws(
    () => validateGenerationRequest(request({
      credential: { credentialId: "credential-1", ownerUserId: "user-1" },
    })),
    (error: unknown) => error instanceof ModelEngineError && error.code === "provider_invalid_request",
  );
});

test("generation request rejects invalid token limits and timeouts", () => {
  assert.throws(() => validateGenerationRequest(request({ maxOutputTokens: 0 })));
  assert.throws(() => validateGenerationRequest(request({ timeoutMs: 120_001 })));
});
