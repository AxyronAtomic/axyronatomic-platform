import { GpuOrchestrator, DryRunAdapter, type ProviderAdapter } from "@axyron/gpu-orchestrator";
import { isProductionEnvironment, isTestEnvironment } from "./env.ts";

function envBool(v: string | undefined, d = false) { if (v == null) return d; return /^(1|true|yes)$/i.test(v); }
function envInt(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : d; }

export function maxTokensHard() { return envInt(process.env.MAX_TOKENS_HARD, 2048); }

function getAdapters(): ProviderAdapter[] {
  // Test-only hook for HTTP/integration E2E: a simulated provider adapter can be
  // injected without enabling paid GPU execution or contacting any real provider.
  if (isTestEnvironment() && !isProductionEnvironment()) {
    const injected = (globalThis as any).__axyronTestGpuAdapter as ProviderAdapter | undefined;
    if (injected) return [injected];
  }
  // OnlineGPU is the exclusive provider. API provisioning is not enabled in
  // this repository, so inference stays fail-closed until an OnlineGPU adapter
  // and immutable artifact authorization are supplied.
  return [new DryRunAdapter("onlinegpu", "onlinegpu_api_adapter_not_configured_manual_ssh_only")];
}

export function makeOrchestrator() {
  const injected = isTestEnvironment() && !isProductionEnvironment() ? (globalThis as any).__axyronTestGpuAdapter as ProviderAdapter | undefined : undefined;
  return new GpuOrchestrator(getAdapters(), {
    operationalCreditBudget: envInt(process.env.GPU_OPERATIONAL_CREDIT_BUDGET, 100),
    authorizedModelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF || undefined,
    authorizedModelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256 || undefined,
    // Simulated in-test adapter only: enables controlled submission flow without
    // any real GPU/provider call or paid execution.
    allowPaidExecution: injected ? true : envBool(process.env.ALLOW_PAID_GPU_EXECUTION, false),
    maxPromptChars: envInt(process.env.MAX_PROMPT_CHARS, 24000),
    maxTokens: maxTokensHard(),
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
