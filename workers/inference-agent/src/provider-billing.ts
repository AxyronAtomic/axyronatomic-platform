export type GpuAiProviderBilling = {
  provider: "gpu.ai";
  source: "gpuai_function_run";
  measured: boolean;
  costUsd: number | null;
  runId: string | null;
};

export function normalizeGpuAiBilling(value: unknown): GpuAiProviderBilling {
  const item = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const rawCost = item.cost_usd;
  const parsedCost = typeof rawCost === "number"
    ? rawCost
    : typeof rawCost === "string" && rawCost.trim() !== ""
      ? Number(rawCost)
      : Number.NaN;
  const measured = Number.isFinite(parsedCost) && parsedCost >= 0;
  const rawRunId = item.run_id;
  const runId = typeof rawRunId === "string" && rawRunId.trim()
    ? rawRunId.trim().slice(0, 128)
    : null;
  return {
    provider: "gpu.ai",
    source: "gpuai_function_run",
    measured,
    costUsd: measured ? parsedCost : null,
    runId,
  };
}
