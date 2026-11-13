import { GpuOrchestrator, DryRunAdapter, type ProviderAdapter } from "@axyron/gpu-orchestrator";

function envBool(v: string | undefined, d = false) { if (v == null) return d; return /^(1|true|yes)$/i.test(v); }
function envInt(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : d; }

export function maxTokensHard() { return envInt(process.env.MAX_TOKENS_HARD, 2048); }

export function makeOrchestrator() {
  // OnlineGPU is the exclusive provider. API provisioning is not enabled in
  // this repository, so inference stays fail-closed until an OnlineGPU adapter
  // and immutable artifact authorization are supplied.
  const adapters: ProviderAdapter[] = [
    new DryRunAdapter("onlinegpu", "onlinegpu_api_adapter_not_configured_manual_ssh_only"),
  ];
  return new GpuOrchestrator(adapters, {
    operationalCreditBudget: envInt(process.env.GPU_OPERATIONAL_CREDIT_BUDGET, 100),
    authorizedModelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF || undefined,
    authorizedModelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256 || undefined,
    allowPaidExecution: envBool(process.env.ALLOW_PAID_GPU_EXECUTION, false),
    maxPromptChars: envInt(process.env.MAX_PROMPT_CHARS, 24000),
    maxTokens: maxTokensHard(),
  });
}

export const gpuOrchestrator = makeOrchestrator();
