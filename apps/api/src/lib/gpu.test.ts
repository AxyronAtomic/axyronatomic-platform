import test from "node:test";
import assert from "node:assert/strict";
import { gpuOrchestrator, makeOrchestrator } from "./gpu.ts";
import type { ProviderAdapter } from "@axyron/gpu-orchestrator";

const prevEnv = { ...process.env };

function restore() {
  for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete (process.env as any)[k];
  for (const [k, v] of Object.entries(prevEnv)) (process.env as any)[k] = v;
  delete (globalThis as any).__axyronTestGpuAdapter;
}

test("gpu orchestrator proxy preserves method context and behavior", async () => {
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.APP_ENV = "test";
  delete (globalThis as any).__axyronTestGpuAdapter;
  const adapters = gpuOrchestrator.getAdapters();
  assert.deepEqual(adapters, ["nanogpt", "gpu.ai"]);
  const req = { userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF, modelRevision: "b".repeat(40), modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256, prompt: "hi", maxTokens: 10 };
  assert.equal(gpuOrchestrator.validate(req as any), null);
  const run = await gpuOrchestrator.run(req as any, 10);
  assert.equal(run.status, "not_configured");
  assert.ok(typeof gpuOrchestrator.getAdapter === "function");
  restore();
});

test("test-only adapter injection is ignored outside APP_ENV=test", async () => {
  process.env.APP_ENV = "production";
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  const adapter: ProviderAdapter = {
    name: "gpu.ai",
    async quote() { return { provider: "gpu.ai", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; },
    async start() { return { providerJobId: "p" }; },
    async cancel() {},
  };
  (globalThis as any).__axyronTestGpuAdapter = adapter;
  const o = makeOrchestrator();
  assert.deepEqual(o.getAdapters(), ["nanogpt", "gpu.ai"]);
  const r = await o.run({ userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF, modelRevision: process.env.AXYRON_MODEL_REVISION, modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256, prompt: "hi", maxTokens: 10 } as any, 10);
  assert.notEqual(r.status, "submitted");
  restore();
});

test("test-only adapter injection allowed only in test and never enables real paid execution", async () => {
  process.env.APP_ENV = "test";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  const adapter: ProviderAdapter = {
    name: "gpu.ai",
    async quote() { return { provider: "gpu.ai", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; },
    async start() { return { providerJobId: "p-test" }; },
    async cancel() {},
  };
  (globalThis as any).__axyronTestGpuAdapter = adapter;
  const r = await gpuOrchestrator.run({ userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF, modelRevision: process.env.AXYRON_MODEL_REVISION, modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256, prompt: "hi", maxTokens: 10 } as any, 10);
  assert.equal(r.status, "submitted");
  assert.equal(r.providerJobId, "p-test");
  // real paid flag remains false in env
  assert.equal(process.env.ALLOW_PAID_GPU_EXECUTION, "false");
  restore();
});

test("explicit provider model is preserved through orchestrator selection", async () => {
  process.env.APP_ENV = "test";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  let receivedModel = "";
  const adapter: ProviderAdapter = {
    name: "nanogpt",
    async quote(req: any) {
      receivedModel = req.providerModelId || "";
      return { provider: "nanogpt", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 };
    },
    async start() { return { providerJobId: "p-test" }; },
    async cancel() {},
  };
  (globalThis as any).__axyronTestGpuAdapter = adapter;
  const o = makeOrchestrator();
  const req = {
    userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF,
    modelRevision: "b".repeat(40), modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256,
    providerModelId: "exact-model-123", prompt: "hello", maxTokens: 8,
  };
  const quote = await o.select(req as any);
  assert.equal(quote?.provider, "nanogpt");
  assert.equal(receivedModel, "exact-model-123");
  restore();
});

test("ambiguous provider response preserves billing correlation metadata", async () => {
  process.env.APP_ENV = "test";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  const adapter: ProviderAdapter = {
    name: "gpu.ai",
    async quote() { return { provider: "gpu.ai", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; },
    async start() {
      throw Object.assign(new Error("receipt missing"), {
        requestId: "ngpt_req_test_123",
        code: "nanogpt_cost_receipt_missing",
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      });
    },
    async cancel() {},
  };
  (globalThis as any).__axyronTestGpuAdapter = adapter;
  const o = makeOrchestrator();
  const result = await o.run({
    userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF,
    modelRevision: "b".repeat(40), modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256,
    prompt: "hello", maxTokens: 8,
  } as any, 1);
  assert.equal(result.status, "unknown");
  assert.equal(result.requestId, "ngpt_req_test_123");
  assert.equal(result.errorCode, "nanogpt_cost_receipt_missing");
  restore();
});

test("NanoGPT catalog pricing normalization is canonical and fail-closed", async () => {
  const { normalizeNanoGptPricing } = await import("./gpu.ts");
  assert.deepEqual(normalizeNanoGptPricing({
    prompt: 0.25,
    completion: 1.5,
    cacheReadInputPer1kTokens: 0.01,
    cacheWriteInputPer1kTokens: 0.02,
    cacheWriteInputPer1kTokens1h: 0.03,
    currency: "usd",
    unit: "per_million_tokens",
  }), {
    inputPerMillion: 0.25,
    outputPerMillion: 1.5,
    cacheReadPer1k: 0.01,
    cacheWritePer1k: 0.02,
    cacheWritePer1k1h: 0.03,
    currency: "USD",
    unit: "per_million_tokens",
    firstContextThresholdTokens: null,
    highContextThresholdTokens: null,
  });
  assert.equal(normalizeNanoGptPricing({ prompt: -1, completion: -2 }), null);
  assert.equal(normalizeNanoGptPricing({}), null);
});

test("NanoGPT model catalog exposes customer pricing using the configured gross margin", async () => {
  process.env.AXYRON_INFERENCE_MARGIN_PERCENT = "30";
  const { normalizeNanoGptModelCatalog } = await import("./gpu.ts");
  const models = normalizeNanoGptModelCatalog([
    { id: "text-a", name: "Text A", available: true, output_modalities: ["text"], pricing: { prompt: 0.7, completion: 1.4 } },
  ]);
  assert.equal(models[0].customerPricing?.inputPerMillion, 1);
  assert.equal(models[0].customerPricing?.outputPerMillion, 2);
  restore();
});

test("NanoGPT catalog rejects non-USD pricing instead of exposing it as customer USD", async () => {
  const { normalizeNanoGptModelCatalog } = await import("./gpu.ts");
  const models = normalizeNanoGptModelCatalog([
    { id: "eur-model", available: true, output_modalities: ["text"], pricing: { prompt: 0.2, completion: 0.8, currency: "EUR" } },
  ]);
  assert.equal(models[0].pricing, null);
  assert.equal(models[0].customerPricing, null);
});

test("NanoGPT model catalog normalization keeps all available text models and does not invent pricing", async () => {
  const { normalizeNanoGptModelCatalog } = await import("./gpu.ts");
  const models = normalizeNanoGptModelCatalog([
    { id: "text-a", name: "Text A", available: true, output_modalities: ["text"], pricing: { prompt: 0.2, completion: 0.8 } },
    { id: "image-a", available: true, output_modalities: ["image"], pricing: { prompt: 1, completion: 2 } },
    { id: "disabled-a", available: false, output_modalities: ["text"], pricing: { prompt: 1, completion: 2 } },
    { id: "text-b", available: true, output_modalities: ["text"] },
  ]);
  assert.deepEqual(models.map(m => m.id), ["text-a", "text-b"]);
  assert.deepEqual(models[0].pricing, {
    inputPerMillion: 0.2,
    outputPerMillion: 0.8,
    cacheReadPer1k: null,
    cacheWritePer1k: null,
    cacheWritePer1k1h: null,
    currency: "USD",
    unit: "per_million_tokens",
    firstContextThresholdTokens: null,
    highContextThresholdTokens: null,
  });
  assert.equal(models[1].pricing, null);
});

test("NanoGPT billing parser reads non-stream pricing receipt and rejects non-USD currency", async () => {
  const { extractNanoGptCost } = await import("./gpu.ts");
  assert.equal(extractNanoGptCost(new Headers(), {
    x_nanogpt_pricing: { cost: 0.00125, paymentSource: "USD" },
  }), 0.00125);
  assert.equal(extractNanoGptCost(new Headers(), {
    x_nanogpt_pricing: { amount: 0.5, currency: "XNO" },
  }), null);
  assert.equal(extractNanoGptCost(new Headers(), {
    usage: { cost: 0.001 },
  }), null);
  const headers = new Headers({ "x_nanogpt_pricing": JSON.stringify({ cost: 0.002, currency: "USD" }) });
  assert.equal(extractNanoGptCost(headers, {}), 0.002);
});


test("NanoGPT adapter sends authenticated Chat Completions request and settles reported USD receipt", async () => {
  process.env.APP_ENV = "test";
  process.env.NODE_ENV = "test";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  process.env.ALLOW_PAID_GPU_EXECUTION = "true";
  process.env.NANOGPT_API_KEY = "test-nanogpt-key";
  process.env.NANOGPT_API_BASE = "https://api.nano-gpt.com/api/v1";
  process.env.NANOGPT_MODEL = "openai/gpt-6.1-sol";
  process.env.NANOGPT_MAX_COST_USD_PER_REQUEST = "0.25";
  process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";

  const previousFetch = globalThis.fetch;
  let request: { url: string; init?: RequestInit } | null = null;
  (globalThis as any).fetch = async (input: unknown, init?: RequestInit) => {
    request = { url: String(input), init };
    return new Response(JSON.stringify({
      id: "ngpt_test_1",
      model: "openai/gpt-6.1-sol",
      choices: [{ message: { content: "respuesta NanoGPT" } }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      x_nanogpt_pricing: { cost: 0.001, currency: "USD" },
    }), {
      status: 200,
      headers: { "content-type": "application/json", "x-request-id": "req_test_1" },
    });
  };

  try {
    delete (globalThis as any).__axyronTestGpuAdapter;
    const o = makeOrchestrator();
    const result = await o.run({
      userId: "u",
      modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF,
      modelRevision: "b".repeat(40),
      modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256,
      providerModelId: "openai/gpt-6.1-sol",
      prompt: "hello",
      maxTokens: 8,
      temperature: 0.2,
    } as any, 25);

    assert.equal(result.status, "submitted");
    assert.equal(result.provider, "nanogpt");
    assert.equal(result.providerJobId, "ngpt_test_1");
    assert.equal(result.completed, true);
    assert.equal((result.output as any).text, "respuesta NanoGPT");
    assert.equal((result.output as any).costUsd, 0.001);
    assert.equal(result.consumedCredits, 1);
    assert.equal((request as any)?.url, "https://api.nano-gpt.com/api/v1/chat/completions");
    assert.equal(((request as any)?.init?.headers as Record<string, string>).Authorization, "Bearer test-nanogpt-key");
    assert.equal(JSON.parse(String((request as any)?.init?.body)).model, "openai/gpt-6.1-sol");
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test("NanoGPT adapter reports provider cost above the reservation ceiling without capping the real cost", async () => {
  process.env.APP_ENV = "test";
  process.env.NODE_ENV = "test";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  process.env.ALLOW_PAID_GPU_EXECUTION = "true";
  process.env.NANOGPT_API_KEY = "test-nanogpt-key";
  process.env.NANOGPT_API_BASE = "https://api.nano-gpt.com/api/v1";
  process.env.NANOGPT_MODEL = "openai/gpt-6.1-sol";
  process.env.NANOGPT_MAX_COST_USD_PER_REQUEST = "0.1";
  process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";

  const previousFetch = globalThis.fetch;
  (globalThis as any).fetch = async () => new Response(JSON.stringify({
    id: "ngpt_test_over_ceiling",
    model: "openai/gpt-6.1-sol",
    choices: [{ message: { content: "respuesta cara" } }],
    usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
    x_nanogpt_pricing: { cost: 0.2, currency: "USD" },
  }), {
    status: 200,
    headers: { "content-type": "application/json", "x-request-id": "req_over_ceiling" },
  });

  try {
    delete (globalThis as any).__axyronTestGpuAdapter;
    const o = makeOrchestrator();
    const result = await o.run({
      userId: "u",
      modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF,
      modelRevision: "b".repeat(40),
      modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256,
      providerModelId: "openai/gpt-6.1-sol",
      prompt: "hello",
      maxTokens: 8,
    } as any, 2);

    assert.equal(result.status, "submitted");
    assert.equal(result.completed, true);
    assert.equal(result.consumedCredits, 3);
    assert.equal((result.output as any).costUsd, 0.2);
    assert.equal((result.output as any).axyronChargeUsd, 0.2 / 0.7);
    assert.equal(result.providerJobId, "ngpt_test_over_ceiling");
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test("NanoGPT adapter preserves provider HTTP failures without creating a billable result", async () => {
  process.env.APP_ENV = "test";
  process.env.NANOGPT_API_KEY = "test-key";
  process.env.NANOGPT_API_BASE = "https://api.nano-gpt.com/api/v1";
  process.env.NANOGPT_MAX_COST_USD_PER_REQUEST = "0.10";
  process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";
  process.env.AXYRON_INFERENCE_MARGIN_PERCENT = "30";

  const previousFetch = globalThis.fetch;
  (globalThis as any).fetch = async () => {
    return new Response(JSON.stringify({
      error: { message: "rate limited" },
    }), {
      status: 429,
      headers: { "content-type": "application/json", "x-request-id": "req_rate_limited" },
    });
  };

  try {
    delete (globalThis as any).__axyronTestGpuAdapter;
    const o = makeOrchestrator();
    const adapter = o.getAdapter("nanogpt") as any;
    await assert.rejects(
      adapter.start({
        userId: "u",
        modelRef: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
        modelRevision: "b".repeat(40),
        modelSha256: "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578",
        prompt: "rate limit test",
        maxTokens: 10,
      }),
      (error: any) => error?.code === "nanogpt_http_429"
        && error?.requestId === "req_rate_limited"
        && error?.costUsd === undefined,
    );
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test("NanoGPT adapter fails closed on provider timeout instead of returning a billable success", async () => {
  process.env.APP_ENV = "test";
  process.env.NANOGPT_API_KEY = "test-key";
  process.env.NANOGPT_API_BASE = "https://api.nano-gpt.com/api/v1";
  process.env.NANOGPT_MAX_COST_USD_PER_REQUEST = "0.10";
  process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";
  process.env.AXYRON_INFERENCE_MARGIN_PERCENT = "30";

  const previousFetch = globalThis.fetch;
  (globalThis as any).fetch = async (_input: unknown, init?: { signal?: AbortSignal }) => {
    assert.ok(init?.signal, "adapter must attach an abort signal to provider requests");
    await new Promise<void>((resolve, reject) => {
      const signal = init?.signal;
      const timer = setTimeout(() => reject(Object.assign(new Error("The operation timed out."), { name: "TimeoutError" })), 10);
      if (!signal) return;
      if (signal.aborted) {
        clearTimeout(timer);
        reject(signal.reason);
        return;
      }
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });
  };

  try {
    delete (globalThis as any).__axyronTestGpuAdapter;
    const o = makeOrchestrator();
    const adapter = o.getAdapter("nanogpt") as any;
    await assert.rejects(
      adapter.start({
        userId: "u",
        modelRef: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
        modelRevision: "b".repeat(40),
        modelSha256: "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578",
        prompt: "timeout test",
        maxTokens: 10,
      }),
      (error: any) => error?.name === "TimeoutError",
    );
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test("NanoGPT adapter fails closed when a successful response has no billable USD receipt", async () => {
  process.env.APP_ENV = "test";
  process.env.NODE_ENV = "test";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  process.env.ALLOW_PAID_GPU_EXECUTION = "true";
  process.env.NANOGPT_API_KEY = "test-nanogpt-key";
  process.env.NANOGPT_API_BASE = "https://api.nano-gpt.com/api/v1";
  process.env.NANOGPT_MODEL = "openai/gpt-6.1-sol";
  process.env.NANOGPT_MAX_COST_USD_PER_REQUEST = "0.25";
  process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";

  const previousFetch = globalThis.fetch;
  (globalThis as any).fetch = async () => new Response(JSON.stringify({
    id: "ngpt_test_missing_receipt",
    choices: [{ message: { content: "respuesta sin recibo" } }],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
  }), {
    status: 200,
    headers: { "content-type": "application/json", "x-request-id": "req_missing_receipt" },
  });

  try {
    delete (globalThis as any).__axyronTestGpuAdapter;
    const o = makeOrchestrator();
    const result = await o.run({
      userId: "u",
      modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF,
      modelRevision: "b".repeat(40),
      modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256,
      providerModelId: "openai/gpt-6.1-sol",
      prompt: "hello",
      maxTokens: 8,
    } as any, 25);

    assert.equal(result.status, "unknown");
    assert.equal(result.provider, "nanogpt");
    assert.equal(result.requestId, "req_missing_receipt");
    assert.equal(result.errorCode, "nanogpt_cost_receipt_missing");
    assert.equal(result.providerJobId, "ngpt_test_missing_receipt");
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test("NanoGPT definitive rejection classifier only releases unambiguous provider rejections", async () => {
  const { isNanoGptDefinitiveRejection } = await import("./gpu.ts");
  for (const code of ["nanogpt_http_400", "nanogpt_http_401", "nanogpt_http_403", "nanogpt_http_404", "nanogpt_http_422"]) {
    assert.equal(isNanoGptDefinitiveRejection(code), true, code);
  }
  for (const code of ["nanogpt_http_408", "nanogpt_http_409", "nanogpt_http_429", "nanogpt_http_500", "nanogpt_http_502", "nanogpt_cost_receipt_missing", undefined]) {
    assert.equal(isNanoGptDefinitiveRejection(code), false, String(code));
  }
});
