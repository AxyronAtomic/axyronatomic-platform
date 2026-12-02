import { GpuOrchestrator, type JobRequest, type ProviderAdapter, type ProviderQuote, type ProviderStartResult } from "@axyron/gpu-orchestrator";
import { isProductionEnvironment, isTestEnvironment } from "./env.ts";
import { getAuthorizedModelConfig, validateAuthorizedModelConfig } from "./model.ts";

function envBool(v: string | undefined, d = false) { if (v == null) return d; return /^(1|true|yes)$/i.test(v); }
function envInt(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : d; }
function envFloat(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; }
function envFloatNonNegative(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; }

let nanoGptCatalogCache: { expiresAt: number; models: any[] } | null = null;

export function normalizeNanoGptPricing(p: any) {
  if (!p || typeof p !== "object") return null;
  const nonNegative = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const pricing = {
    inputPerMillion: nonNegative(p.prompt),
    outputPerMillion: nonNegative(p.completion),
    cacheReadPer1k: nonNegative(p.cacheReadInputPer1kTokens),
    cacheWritePer1k: nonNegative(p.cacheWriteInputPer1kTokens),
    cacheWritePer1k1h: nonNegative(p.cacheWriteInputPer1kTokens1h),
    currency: typeof p.currency === "string" && p.currency.trim() ? p.currency.trim().toUpperCase() : "USD",
    unit: typeof p.unit === "string" && p.unit.trim() ? p.unit.trim() : "per_million_tokens",
    firstContextThresholdTokens: nonNegative(p.firstContextThresholdTokens),
    highContextThresholdTokens: nonNegative(p.highContextThresholdTokens),
  };
  const hasPrice = pricing.inputPerMillion != null || pricing.outputPerMillion != null
    || pricing.cacheReadPer1k != null || pricing.cacheWritePer1k != null || pricing.cacheWritePer1k1h != null;
  // Axyron billing is denominated in USD. Never reinterpret another currency
  // as USD when calculating customer prices or credit reservations.
  if (pricing.currency !== "USD") return null;
  return hasPrice ? pricing : null;
}

export function normalizeNanoGptModelCatalog(data: any[]) {
  const customerPrice = (value: number | null) => value == null ? null : axyronChargeUsd(value);
  return data.filter((m: any) => typeof m?.id === "string" && m.id.trim()
    && m.available !== false
    && (!Array.isArray(m.output_modalities) || m.output_modalities.includes("text")))
    .map((m: any) => {
      const pricing = normalizeNanoGptPricing(m.pricing);
      const customerPricing = pricing ? {
        inputPerMillion: customerPrice(pricing.inputPerMillion),
        outputPerMillion: customerPrice(pricing.outputPerMillion),
        cacheReadPer1k: customerPrice(pricing.cacheReadPer1k),
        cacheWritePer1k: customerPrice(pricing.cacheWritePer1k),
        cacheWritePer1k1h: customerPrice(pricing.cacheWritePer1k1h),
        currency: pricing.currency,
        unit: pricing.unit,
        firstContextThresholdTokens: pricing.firstContextThresholdTokens,
        highContextThresholdTokens: pricing.highContextThresholdTokens,
      } : null;
      return {
        id: m.id,
        name: typeof m.name === "string" ? m.name : m.id,
        provider: typeof m.owned_by === "string" ? m.owned_by : null,
        contextLength: Number.isFinite(Number(m.context_length)) ? Number(m.context_length) : null,
        maxOutputTokens: Number.isFinite(Number(m.max_output_tokens)) ? Number(m.max_output_tokens) : null,
        pricing,
        customerPricing,
        capabilities: m.capabilities && typeof m.capabilities === "object" ? m.capabilities : {},
      };
    });
}

export async function getNanoGptModelCatalog() {
  if (nanoGptCatalogCache && nanoGptCatalogCache.expiresAt > Date.now()) return nanoGptCatalogCache.models;
  const base = (process.env.NANOGPT_API_BASE?.trim() || "https://api.nano-gpt.com/api/v1").replace(/\/$/, "");
  const key = process.env.NANOGPT_API_KEY?.trim();
  const response = await fetch(new URL(base + "/models?detailed=true"), {
    headers: key ? { Authorization: "Bearer " + key } : {},
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("nanogpt_catalog_http_" + response.status);
  const body = await response.json() as any;
  if (!Array.isArray(body?.data)) throw new Error("nanogpt_catalog_invalid");
  const models = normalizeNanoGptModelCatalog(body.data);
  nanoGptCatalogCache = { expiresAt: Date.now() + 60_000, models };
  return models;
}

export function isNanoGptDefinitiveRejection(errorCode: string | undefined) {
  // These HTTP failures are explicit provider rejections: no completion/result
  // was returned and the provider did not supply a billable result. Do not
  // automatically retry paid POSTs; release the reservation once the rejection
  // is persisted by the route. 408/409/5xx remain ambiguous and require
  // reconciliation because the provider may have accepted the request.
  return /^nanogpt_http_(400|401|403|404|422)$/.test(String(errorCode || ""));
}

class NanoGptRequestError extends Error {
  readonly requestId?: string;
  readonly providerJobId?: string;
  readonly costUsd?: number;
  readonly usage?: unknown;
  readonly code: string;
  constructor(code: string, details: { requestId?: string; providerJobId?: string; costUsd?: number; usage?: unknown } = {}) {
    super(code);
    this.name = "NanoGptRequestError";
    this.code = code;
    this.requestId = details.requestId;
    this.providerJobId = details.providerJobId;
    this.costUsd = details.costUsd;
    this.usage = details.usage;
  }
}

export function axyronChargeUsd(providerCostUsd: number) {
  const marginPercent = envFloatNonNegative(process.env.AXYRON_INFERENCE_MARGIN_PERCENT, 30);
  if (!Number.isFinite(providerCostUsd) || providerCostUsd < 0 || !Number.isFinite(marginPercent) || marginPercent < 0 || marginPercent >= 100) {
    throw new Error("inference_margin_not_configured");
  }
  // This is a true gross margin on the customer sale price, not a markup.
  // Example: $1.00 provider cost at 30% margin => $1.4286 customer price.
  return providerCostUsd / (1 - marginPercent / 100);
}

function creditsForUsd(usd: number) {
  const centsPerCredit = envFloat(process.env.CREDITS_PRICE_CENTS_PER_CREDIT, 0);
  if (!Number.isFinite(usd) || usd < 0 || !Number.isSafeInteger(centsPerCredit) || centsPerCredit <= 0) throw new Error("credit_conversion_not_configured");
  return Math.ceil((axyronChargeUsd(usd) * 100) / centsPerCredit);
}

export function extractNanoGptCost(headers: Headers, body: any): number | null {
  // NanoGPT documents x_nanogpt_pricing as a top-level JSON object for
  // non-streaming responses and as a response header in some integrations.
  const receipts: any[] = [body?.x_nanogpt_pricing];
  const raw = headers.get("x_nanogpt_pricing");
  if (raw) {
    try { receipts.push(JSON.parse(raw)); } catch {}
  }
  for (const receipt of receipts) {
    if (!receipt || typeof receipt !== "object") continue;
    const cost = Number(receipt.cost ?? receipt.amount);
    const currency = String(receipt.currency ?? receipt.paymentSource ?? "").toUpperCase();
    if (currency === "USD" && Number.isFinite(cost) && cost >= 0) return cost;
  }
  // Generic usage.cost is accepted only when the response explicitly identifies USD.
  const usageCost = Number(body?.usage?.cost_usd ?? body?.cost_usd);
  if (Number.isFinite(usageCost) && usageCost >= 0) return usageCost;
  return null;
}

class NanoGptAdapter implements ProviderAdapter {
  readonly name = "nanogpt" as const;

  async quote(req: JobRequest): Promise<ProviderQuote> {
    const enabled = Boolean(process.env.NANOGPT_API_KEY?.trim());
    const base = process.env.NANOGPT_API_BASE?.trim() || "https://api.nano-gpt.com/api/v1";
    const model = process.env.NANOGPT_MODEL?.trim() || "auto-model";
    if (!enabled) {
      return { provider: this.name, compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "nanogpt_api_key_not_configured" };
    }
    // Fail closed: an estimate is not a spending limit. Reserve against an
    // explicitly configured per-request USD ceiling before calling NanoGPT.
    const maxCostUsd = envFloat(process.env.NANOGPT_MAX_COST_USD_PER_REQUEST, 0);
    const centsPerCredit = envFloat(process.env.CREDITS_PRICE_CENTS_PER_CREDIT, 0);
    if (maxCostUsd <= 0) {
      return { provider: this.name, compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "nanogpt_request_cost_cap_not_configured" };
    }
    if (centsPerCredit <= 0) {
      return { provider: this.name, compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "credit_conversion_not_configured" };
    }
    return {
      provider: this.name,
      compatible: Boolean(base && model),
      estimatedCredits: creditsForUsd(maxCostUsd),
      estimatedSeconds: envInt(process.env.NANOGPT_ESTIMATED_SECONDS, 30),
    };
  }

  async start(req: JobRequest): Promise<ProviderStartResult> {
    const key = process.env.NANOGPT_API_KEY?.trim();
    if (!key) throw new Error("nanogpt_api_key_not_configured");
    const base = (process.env.NANOGPT_API_BASE?.trim() || "https://api.nano-gpt.com/api/v1").replace(/\/$/, "");
    const model = req.providerModelId || process.env.NANOGPT_MODEL?.trim() || "auto-model";
    const response = await fetch(new URL(`${base}/chat/completions`), {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: req.prompt }],
        max_tokens: req.maxTokens,
        temperature: req.temperature,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(envInt(process.env.NANOGPT_TIMEOUT_SECONDS, 90) * 1000),
    });
    const body = await response.json().catch(() => ({}));
    const requestId = response.headers.get("x-request-id") || body?.x_nanogpt_pricing?.requestId || undefined;
    const providerJobId = typeof body?.id === "string" && body.id.trim() ? body.id : undefined;
    const usage = body?.usage;
    if (!response.ok) {
      throw new NanoGptRequestError(`nanogpt_http_${response.status}`, {
        requestId, providerJobId, usage,
      });
    }
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      throw new NanoGptRequestError("nanogpt_empty_result", { requestId, providerJobId, usage });
    }
    const costUsd = extractNanoGptCost(response.headers, body);
    if (costUsd == null) {
      throw new NanoGptRequestError("nanogpt_cost_receipt_missing", { requestId, providerJobId, usage });
    }
    return {
      providerJobId: String(body?.id || `nanogpt-${Date.now()}`),
      endpoint: new URL(`${base}/chat/completions`).toString(),
      status: "completed",
      completed: true,
      output: {
        text,
        provider: "nanogpt",
        model: body?.model || model,
        usage: body?.usage,
        costUsd,
        providerCostUsd: costUsd,
        axyronChargeUsd: axyronChargeUsd(costUsd),
        requestId,
      },
      consumedCredits: creditsForUsd(costUsd),
    };
  }

  async cancel(): Promise<void> {}
}

export function maxTokensHard() { return envInt(process.env.MAX_TOKENS_HARD, 256); }

// Provider identity and private-runtime configuration are checked before the chat route can reserve credits.
class GpuAiWorkerQueueAdapter implements ProviderAdapter {
  readonly name = "gpu.ai" as const;

  async quote(_req: JobRequest): Promise<ProviderQuote> {
    const enabled = envBool(process.env.ALLOW_PAID_GPU_EXECUTION, false);
    const workerSession = Boolean(process.env.GPU_BRIDGE_WORKER_SESSION_ID?.trim());
    const runtimeAddress = process.env.INFERENCE_RUNTIME_URL?.trim() ?? "";
    let runtimeUrl = false;
    try {
      const parsed = new URL(runtimeAddress);
      const securePublicUrl = parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
      const privateRailwayUrl = parsed.protocol === "http:" && parsed.hostname.endsWith(".railway.internal") && parsed.port === "8090" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
      runtimeUrl = securePublicUrl || privateRailwayUrl;
    } catch {
      runtimeUrl = false;
    }
    const runtimeBearer = process.env.AXYRON_RUNTIME_BEARER_TOKEN?.trim() ?? "";
    const runtimeToken = runtimeBearer.length >= 32;
    let runtimeReachable = false;
    if (enabled && runtimeUrl && runtimeToken) {
      try {
        const response = await fetch(new URL("/health/auth", runtimeAddress), {
          method: "GET",
          headers: { Authorization: `Bearer ${runtimeBearer}` },
          redirect: "error",
          signal: AbortSignal.timeout(2000),
        });
        const health = response.ok ? await response.json() as { gpu_api_key_configured?: boolean; gpu_api_key_authenticated?: boolean } : {};
        runtimeReachable = response.ok && health.gpu_api_key_configured === true;
      } catch {
        runtimeReachable = false;
      }
    }
    const compatible = enabled && workerSession && runtimeUrl && runtimeToken && runtimeReachable;
    return {
      provider: this.name,
      compatible,
      estimatedCredits: compatible ? envInt(process.env.GPU_AI_ESTIMATED_CREDITS, 1) : 0,
      estimatedSeconds: compatible ? envInt(process.env.GPU_AI_ESTIMATED_SECONDS, 120) : 0,
      reason: compatible ? undefined : "gpu_ai_runtime_or_paid_authorization_not_configured",
    };
  }

  // Chat creates the durable GPU.ai worker-queue record after reserving credits.
  // Direct provider submission is intentionally disabled to avoid a second path.
  async start(_req: JobRequest): Promise<ProviderStartResult> {
    throw new Error("gpu_ai_inference_requires_authorized_worker_queue");
  }

  async cancel(): Promise<void> {}
}

function getAdapters(): ProviderAdapter[] {
  if (isTestEnvironment() && !isProductionEnvironment()) {
    const injected = (globalThis as any).__axyronTestGpuAdapter as ProviderAdapter | undefined;
    if (injected) return [injected];
  }
  return [new NanoGptAdapter(), new GpuAiWorkerQueueAdapter()];
}
export function makeOrchestrator() {
  const injected = isTestEnvironment() && !isProductionEnvironment() ? (globalThis as any).__axyronTestGpuAdapter as ProviderAdapter | undefined : undefined;
  const model = getAuthorizedModelConfig();
  const modelValidation = validateAuthorizedModelConfig(model);
  return new GpuOrchestrator(getAdapters(), {
    operationalCreditBudget: envInt(process.env.GPU_OPERATIONAL_CREDIT_BUDGET, 100),
    authorizedModelRef: modelValidation ? undefined : model.ref,
    authorizedModelSha256: modelValidation ? undefined : model.sha256,
    authorizedModelRevision: modelValidation ? undefined : model.revision,
    allowPaidExecution: injected ? true : envBool(process.env.ALLOW_PAID_GPU_EXECUTION, false),
    // The native AXYRON checkpoint remains capped at 256 by route policy.
    // Explicit NanoGPT catalog selections use their own per-model output cap.
    maxPromptChars: envInt(process.env.NANOGPT_MAX_PROMPT_CHARS, 65536),
    maxTokens: Math.max(model.maxTokens, 8192),
  });
}

export const gpuOrchestrator = new Proxy({} as GpuOrchestrator, {
  get(_t, prop, receiver) {
    const orchestrator = makeOrchestrator();
    const value = Reflect.get(orchestrator as any, prop, orchestrator);
    if (typeof value === "function") return value.bind(orchestrator);
    return value;
  },
}) as GpuOrchestrator;
