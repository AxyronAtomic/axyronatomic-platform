import { GpuOrchestrator, RunpodAdapter, DryRunAdapter, type ProviderAdapter } from "@axyron/gpu-orchestrator";

function envBool(v: string | undefined, d = false) { if (v == null) return d; return /^(1|true|yes)$/i.test(v); }
function envInt(v: string | undefined, d: number) { if (v == null || v.trim() === "") return d; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : d; }

export function maxTokensHard() { return envInt(process.env.MAX_TOKENS_HARD, 2048); }

export function makeOrchestrator() {
  // Modal is intentionally excluded: its current adapter targets an unapproved Qwen+LoRA runtime.
  // Only a provider explicitly configured for the approved native artifact may be considered.
  const adapters: ProviderAdapter[] = [
    new RunpodAdapter({
      apiKey: process.env.RUNPOD_API_KEY || undefined,
      endpointId: process.env.RUNPOD_ENDPOINT_ID || undefined,
      baseUrl: process.env.RUNPOD_API_BASE || undefined,
    }),
  ];
  if (!(process.env.RUNPOD_API_KEY && process.env.RUNPOD_ENDPOINT_ID)) {
    adapters.push(new DryRunAdapter("other", "no_gpu_provider_configured"));
  }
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
