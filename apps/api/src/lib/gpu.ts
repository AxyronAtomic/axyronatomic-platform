import { GpuOrchestrator, DryRunAdapter, type ProviderAdapter } from "@axyron/gpu-orchestrator";
import { isProductionEnvironment, isTestEnvironment } from "./env.ts";
import { getAuthorizedModelConfig, validateAuthorizedModelConfig } from "./model.ts";

function envBool(v: string | undefined, d = false) { if (v == null) return d; return /^(1|true|yes)$/i.test(v); }
function envInt(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : d; }

export function maxTokensHard() { return envInt(process.env.MAX_TOKENS_HARD, 256); }

function getAdapters(): ProviderAdapter[] {
  if (isTestEnvironment() && !isProductionEnvironment()) {
    const injected = (globalThis as any).__axyronTestGpuAdapter as ProviderAdapter | undefined;
    if (injected) return [injected];
  }
  return [new DryRunAdapter("gpu.ai", "gpu.ai_api_adapter_not_configured_manual_ssh_only")];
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
    maxPromptChars: envInt(process.env.MAX_PROMPT_CHARS, 24000),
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
