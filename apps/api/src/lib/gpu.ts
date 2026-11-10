import { GpuOrchestrator, ModalAdapter, RunpodAdapter, DryRunAdapter, type ProviderAdapter } from "@axyron/gpu-orchestrator";

function envBool(v: string | undefined, d = false) { if (v == null) return d; return /^(1|true|yes)$/i.test(v); }
function envInt(v: string | undefined, d: number) { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : d; }

export function makeOrchestrator() {
  const adapters: ProviderAdapter[] = [
    new ModalAdapter({
      endpointBaseUrl: process.env.MODAL_AXYRON_ENDPOINT_BASE_URL || undefined,
      authToken: process.env.MODAL_AXYRON_AUTH_TOKEN || undefined,
      appName: process.env.MODAL_AXYRON_APP || undefined,
    }),
    new RunpodAdapter({
      apiKey: process.env.RUNPOD_API_KEY || undefined,
      endpointId: process.env.RUNPOD_ENDPOINT_ID || undefined,
      baseUrl: process.env.RUNPOD_API_BASE || undefined,
    }),
  ];
  if (!process.env.MODAL_AXYRON_ENDPOINT_BASE_URL && !(process.env.RUNPOD_API_KEY && process.env.RUNPOD_ENDPOINT_ID)) {
    adapters.push(new DryRunAdapter("other", "no_gpu_provider_configured"));
  }
  return new GpuOrchestrator(adapters, {
    operationalCreditBudget: envInt(process.env.GPU_OPERATIONAL_CREDIT_BUDGET, 100),
    authorizedModelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF || undefined,
    authorizedModelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256 || undefined,
    allowPaidExecution: envBool(process.env.ALLOW_PAID_GPU_EXECUTION, false),
    maxPromptChars: envInt(process.env.MAX_PROMPT_CHARS, 24000),
    maxTokens: envInt(process.env.MAX_TOKENS_HARD, 2048),
  });
}

export const gpuOrchestrator = makeOrchestrator();
