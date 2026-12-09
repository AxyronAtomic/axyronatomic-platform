import assert from "node:assert/strict";
import test from "node:test";
import {
  ModelEngineError,
  ModelRoutingError,
  resolveModelRoute,
  validateGenerationRequest,
  type ModelDescriptor,
  type ModelGenerationRequest,
  type ModelRoutingInput,
  type ProviderDescriptor,
} from "./index.ts";

const verifiedProvider: ProviderDescriptor = {
  id: "provider",
  displayName: "Provider",
  integrationState: "verified",
  supportedAccessModes: ["free_shared", "byok", "premium"],
};

const freeModel: ModelDescriptor = {
  id: "provider:free-model",
  providerId: "provider",
  providerModelId: "free-model",
  displayName: "Free model",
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

const paidModel: ModelDescriptor = {
  ...freeModel,
  id: "provider:paid-model",
  providerModelId: "paid-model",
  displayName: "Paid model",
  pricing: {
    currency: "USD",
    inputPerMillionTokens: 0.5,
    outputPerMillionTokens: 1.5,
    source: "provider_catalog",
    verifiedAt: "2026-12-05T00:00:00.000Z",
  },
  freeEvidence: undefined,
};

function input(overrides: Partial<ModelRoutingInput> = {}): ModelRoutingInput {
  return {
    accessMode: "free_shared",
    modelId: freeModel.id,
    provider: verifiedProvider,
    model: freeModel,
    providerVerified: true,
    flags: { modelEngineEnabled: true, byokEnabled: true, freeEnabled: true },
    freePolicyAvailable: true,
    ...overrides,
  };
}

function expectRoutingError(
  run: () => unknown,
  code: string,
  status: number,
): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ModelRoutingError, "expected ModelRoutingError");
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.equal(error.name, "ModelRoutingError");
    assert.ok(error.message.length > 0, "message must not be empty");
    return true;
  });
}

test("routes the three valid access modes without changing the requested mode", () => {
  const free = resolveModelRoute(input());
  assert.deepEqual(free, {
    mode: "free_shared",
    providerId: "provider",
    modelId: "provider:free-model",
    requiresCredential: false,
  });

  const byok = resolveModelRoute(input({
    accessMode: "byok",
    credentialId: "credential-1",
  }));
  assert.deepEqual(byok, {
    mode: "byok",
    providerId: "provider",
    modelId: "provider:free-model",
    requiresCredential: true,
  });

  const premium = resolveModelRoute(input({
    accessMode: "premium",
    model: paidModel,
    modelId: paidModel.id,
  }));
  assert.deepEqual(premium, {
    mode: "premium",
    providerId: "provider",
    modelId: "provider:paid-model",
    requiresCredential: false,
  });
});

test("master flag gates every mode, including premium", () => {
  const flags = { modelEngineEnabled: false, byokEnabled: true, freeEnabled: true };
  expectRoutingError(() => resolveModelRoute(input({ flags })), "model_engine_disabled", 503);
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "byok",
    credentialId: "credential-1",
    flags,
  })), "model_engine_disabled", 503);
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "premium",
    model: paidModel,
    modelId: paidModel.id,
    flags,
  })), "model_engine_disabled", 503);
});

test("per-mode flags gate only their own mode", () => {
  const flags = { modelEngineEnabled: true, byokEnabled: false, freeEnabled: false };

  expectRoutingError(() => resolveModelRoute(input({ flags })), "free_disabled", 503);
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "byok",
    credentialId: "credential-1",
    flags,
  })), "byok_disabled", 503);
  assert.equal(resolveModelRoute(input({
    accessMode: "premium",
    model: paidModel,
    modelId: paidModel.id,
    flags,
  })).mode, "premium");
});

test("invalid access mode is rejected even though the type claims otherwise", () => {
  expectRoutingError(
    () => resolveModelRoute(input({ accessMode: "enterprise" as ModelRoutingInput["accessMode"] })),
    "invalid_access_mode",
    400,
  );
  // Flag checks come first, so a disabled engine still wins over a bad mode.
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "enterprise" as ModelRoutingInput["accessMode"],
    flags: { modelEngineEnabled: false, byokEnabled: false, freeEnabled: false },
  })), "model_engine_disabled", 503);
});

test("model availability, provider identity and requested id must agree", () => {
  expectRoutingError(
    () => resolveModelRoute(input({ model: { ...freeModel, availability: "unavailable" } })),
    "model_not_available",
    409,
  );
  expectRoutingError(
    () => resolveModelRoute(input({ model: { ...freeModel, availability: "deprecated" } })),
    "model_not_available",
    409,
  );
  expectRoutingError(
    () => resolveModelRoute(input({ model: { ...freeModel, providerId: "other" } })),
    "model_not_available",
    409,
  );
  expectRoutingError(
    () => resolveModelRoute(input({ modelId: "provider:other-model" })),
    "model_not_available",
    409,
  );
  expectRoutingError(
    () => resolveModelRoute(input({ modelId: "   " })),
    "model_not_available",
    409,
  );
});

test("a model must explicitly list the requested access mode", () => {
  const byokOnly: ModelDescriptor = { ...freeModel, accessModes: ["byok"] };
  expectRoutingError(
    () => resolveModelRoute(input({ model: byokOnly })),
    "model_not_eligible_for_mode",
    403,
  );
  // No downgrade or upgrade: premium is not substituted for a rejected free request.
  expectRoutingError(
    () => resolveModelRoute(input({ model: byokOnly, accessMode: "premium" })),
    "model_not_eligible_for_mode",
    403,
  );
});

test("free models need evidence and zero price, premium models need a price", () => {
  expectRoutingError(() => resolveModelRoute(input({ model: { ...freeModel, freeEvidence: undefined } })),
    "model_not_eligible_for_mode", 403);
  expectRoutingError(() => resolveModelRoute(input({
    model: { ...freeModel, freeEvidence: { ...freeModel.freeEvidence!, termsReviewed: false } },
  })), "model_not_eligible_for_mode", 403);
  expectRoutingError(() => resolveModelRoute(input({
    model: { ...freeModel, pricing: { ...freeModel.pricing!, inputPerMillionTokens: 0.01 } },
  })), "model_not_eligible_for_mode", 403);

  const noPrice: ModelDescriptor = { ...paidModel, pricing: null };
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "premium",
    model: noPrice,
    modelId: noPrice.id,
  })), "model_not_eligible_for_mode", 403);
});

test("unverified providers cannot be routed in any mode", () => {
  expectRoutingError(
    () => resolveModelRoute(input({ providerVerified: false })),
    "provider_not_configured",
    503,
  );
  expectRoutingError(() => resolveModelRoute(input({
    provider: { ...verifiedProvider, integrationState: "configured_unverified" },
  })), "provider_not_configured", 503);
  expectRoutingError(() => resolveModelRoute(input({
    provider: { ...verifiedProvider, integrationState: "disabled" },
  })), "provider_not_configured", 503);
  expectRoutingError(() => resolveModelRoute(input({
    provider: { ...verifiedProvider, integrationState: "not_configured" },
  })), "provider_not_configured", 503);

  // Verification is checked before credentials: no credential probing of a dead provider.
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "byok",
    providerVerified: false,
  })), "provider_not_configured", 503);
});

test("BYOK requires a credential and other modes must not carry one", () => {
  expectRoutingError(
    () => resolveModelRoute(input({ accessMode: "byok" })),
    "byok_credential_required",
    400,
  );
  expectRoutingError(
    () => resolveModelRoute(input({ accessMode: "byok", credentialId: "   " })),
    "byok_credential_required",
    400,
  );
  expectRoutingError(
    () => resolveModelRoute(input({ credentialId: "credential-1" })),
    "credential_not_allowed_for_access_mode",
    400,
  );
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "premium",
    model: paidModel,
    modelId: paidModel.id,
    credentialId: "credential-1",
  })), "credential_not_allowed_for_access_mode", 400);
});

test("free routing requires an available quota policy", () => {
  expectRoutingError(
    () => resolveModelRoute(input({ freePolicyAvailable: false })),
    "free_quota_policy_unavailable",
    503,
  );
  // The policy only constrains free access.
  assert.equal(resolveModelRoute(input({
    accessMode: "byok",
    credentialId: "credential-1",
    freePolicyAvailable: false,
  })).mode, "byok");
  assert.equal(resolveModelRoute(input({
    accessMode: "premium",
    model: paidModel,
    modelId: paidModel.id,
    freePolicyAvailable: false,
  })).mode, "premium");
});

test("no fallback: every failure reports the requested mode's own error", () => {
  const cases: Array<{ label: string; input: ModelRoutingInput; code: string }> = [
    { label: "free: missing evidence", input: input({ model: { ...freeModel, freeEvidence: undefined } }), code: "model_not_eligible_for_mode" },
    { label: "free: no policy", input: input({ freePolicyAvailable: false }), code: "free_quota_policy_unavailable" },
    { label: "byok: no credential", input: input({ accessMode: "byok" }), code: "byok_credential_required" },
    { label: "byok: unverified", input: input({ accessMode: "byok", credentialId: "c", providerVerified: false }), code: "provider_not_configured" },
    { label: "premium: credential", input: input({ accessMode: "premium", model: paidModel, modelId: paidModel.id, credentialId: "c" }), code: "credential_not_allowed_for_access_mode" },
    { label: "premium: no price", input: input({ accessMode: "premium", model: { ...paidModel, pricing: null }, modelId: paidModel.id }), code: "model_not_eligible_for_mode" },
  ];

  for (const { label, input: routingInput, code } of cases) {
    assert.throws(() => resolveModelRoute(routingInput), (error: unknown) => {
      assert.ok(error instanceof ModelRoutingError, `${label}: expected ModelRoutingError`);
      assert.equal(error.code, code, label);
      // A routing failure never surfaces another mode's gate.
      const foreignPrefixes = routingInput.accessMode === "free_shared"
        ? ["byok_", "premium_"]
        : routingInput.accessMode === "byok" ? ["free_", "premium_"] : ["free_", "byok_"];
      assert.ok(!foreignPrefixes.some(prefix => error.code.startsWith(prefix)), `${label}: foreign mode error`);
      return true;
    });
  }

  // Successes never return a substituted mode either.
  for (const request of [
    input(),
    input({ accessMode: "byok", credentialId: "credential-1" }),
    input({ accessMode: "premium", model: paidModel, modelId: paidModel.id }),
  ]) {
    assert.equal(resolveModelRoute(request).mode, request.accessMode);
  }
});

test("routing errors are sanitized and expose nothing but a stable message", () => {
  const secretish = "sk-live-do-not-echo";
  assert.throws(() => resolveModelRoute(input({
    accessMode: "byok",
    credentialId: "   ",
  })), (error: unknown) => {
    assert.ok(error instanceof ModelRoutingError);
    assert.ok(!error.message.includes(secretish));
    assert.ok(!error.message.includes("provider:free-model"));
    return true;
  });
  // Credential references are never part of the error surface.
  assert.throws(() => resolveModelRoute(input({ credentialId: secretish })), (error: unknown) => {
    assert.ok(error instanceof ModelRoutingError);
    assert.ok(!error.message.includes(secretish));
    assert.ok(!JSON.stringify({ ...error, message: error.message }).includes(secretish));
    return true;
  });
});

test("injectable eligibility predicate is used, and the default stays strict", () => {
  const unpriceable = { ...paidModel, pricing: null };
  const lenient = resolveModelRoute(input({
    accessMode: "premium",
    model: unpriceable,
    modelId: unpriceable.id,
  }), {
    isEligible: () => true,
  });
  assert.equal(lenient.mode, "premium");
  // The injected predicate must not be the only gate: verification still applies.
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "premium",
    model: unpriceable,
    modelId: unpriceable.id,
    providerVerified: false,
  }), {
    isEligible: () => true,
  }), "provider_not_configured", 503);
  expectRoutingError(() => resolveModelRoute(input({
    accessMode: "premium",
    model: { ...paidModel, pricing: null },
    modelId: paidModel.id,
  })), "model_not_eligible_for_mode", 403);
});

test("generation request validation is unchanged by routing", () => {
  const request: ModelGenerationRequest = {
    requestId: "request-1",
    userId: "user-1",
    model: freeModel,
    accessMode: "free_shared",
    messages: [{ role: "user", content: "hello" }],
    maxOutputTokens: 128,
    idempotencyKey: "idempotency-1",
    timeoutMs: 10_000,
  };
  assert.doesNotThrow(() => validateGenerationRequest(request));
  assert.throws(() => validateGenerationRequest({ ...request, accessMode: "byok" }), (error: unknown) =>
    error instanceof ModelEngineError && error.code === "provider_authentication_failed");
  assert.doesNotThrow(() => validateGenerationRequest({
    ...request,
    accessMode: "byok",
    credential: { credentialId: "credential-1" },
  }));
});
