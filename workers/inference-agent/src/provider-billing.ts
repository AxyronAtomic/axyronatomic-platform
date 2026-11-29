export type GpuAiProviderBilling = {
  provider: "gpu.ai";
  source: "gpuai_function_run";
  measured: boolean;
  generationCostUsd: number | null;
  warmupCostUsd: number | null;
  totalCostUsd: number | null;
  runId: string | null;
  warmupRunId: string | null;
  instanceId: string | null;
  warmupInstanceId: string | null;
};

function cost(value: unknown): number | null {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim() !== ""
      ? Number(value)
      : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function runId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 128) : null;
}

export function normalizeGpuAiBilling(value: unknown): GpuAiProviderBilling {
  const item = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const generationCostUsd = cost(item.cost_usd);
  const warmupCostUsd = cost(item.warmup_cost_usd);
  const measured = generationCostUsd !== null && warmupCostUsd !== null && item.measured === true;
  return {
    provider: "gpu.ai",
    source: "gpuai_function_run",
    measured,
    generationCostUsd,
    warmupCostUsd,
    totalCostUsd: measured ? Number((generationCostUsd + warmupCostUsd).toFixed(8)) : null,
    runId: runId(item.run_id),
    warmupRunId: runId(item.warmup_run_id),
    instanceId: runId(item.instance_id),
    warmupInstanceId: runId(item.warmup_instance_id),
  };
}
