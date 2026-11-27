import { GpuOrchestrator, type JobRequest, type ProviderAdapter, type ProviderQuote, type ProviderStartResult } from "@axyron/gpu-orchestrator";
import { isProductionEnvironment, isTestEnvironment } from "./env.ts";
import { getAuthorizedModelConfig, validateAuthorizedModelConfig } from "./model.ts";

function envBool(v: string | undefined, d = false) { if (v == null) return d; return /^(1|true|yes)$/i.test(v); }
function envInt(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : d; }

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
        runtimeReachable = response.ok && health.gpu_api_key_authenticated === true;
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
  return [new GpuAiWorkerQueueAdapter()];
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
    maxPromptChars: envInt(process.env.MAX_PROMPT_CHARS, 16384),
    maxTokens: model.maxTokens,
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
