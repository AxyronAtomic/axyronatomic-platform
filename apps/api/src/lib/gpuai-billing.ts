export type GpuAiUsageRow = {
  bucket_start: string;
  gpu_type?: string;
  instance_id?: string;
  gpu_seconds: number;
  cost_cents: number;
};

function parseUsagePage(payload: unknown): { data: GpuAiUsageRow[]; nextCursor: string | null } {
  if (!payload || typeof payload !== "object") throw new Error("gpuai_usage_schema_invalid");
  const value = payload as { data?: unknown; next_cursor?: unknown };
  if (!Array.isArray(value.data)) throw new Error("gpuai_usage_schema_invalid");
  const data = value.data.map((item: any) => {
    const gpuSeconds = Number(item?.gpu_seconds);
    const costCents = Number(item?.cost_cents);
    if (
      !item || typeof item.bucket_start !== "string" ||
      !Number.isFinite(Date.parse(item.bucket_start)) ||
      !Number.isSafeInteger(gpuSeconds) || gpuSeconds < 0 ||
      !Number.isSafeInteger(costCents) || costCents < 0 ||
      (item.gpu_type !== undefined && typeof item.gpu_type !== "string") ||
      (item.instance_id !== undefined && typeof item.instance_id !== "string")
    ) throw new Error("gpuai_usage_schema_invalid");
    return {
      bucket_start: item.bucket_start,
      ...(typeof item.gpu_type === "string" ? { gpu_type: item.gpu_type } : {}),
      ...(typeof item.instance_id === "string" ? { instance_id: item.instance_id } : {}),
      gpu_seconds: gpuSeconds,
      cost_cents: costCents,
    };
  });
  const nextCursor = value.next_cursor == null ? null : value.next_cursor;
  if (nextCursor !== null && (typeof nextCursor !== "string" || nextCursor.length > 2048)) {
    throw new Error("gpuai_usage_schema_invalid");
  }
  return { data, nextCursor };
}

export async function fetchGpuAiUsage(apiKey: string, days = 30, fetcher: typeof fetch = fetch) {
  if (!apiKey.trim() || !Number.isSafeInteger(days) || days < 1 || days > 90) {
    throw new Error("gpuai_usage_unavailable");
  }
  const end = new Date();
  const start = new Date(end.getTime() - days * 24 * 60 * 60_000);
  const rows: GpuAiUsageRow[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const url = new URL("https://api.gpu.ai/v1/usage");
    url.searchParams.set("bucket", "day");
    url.searchParams.set("group_by", "instance_id");
    url.searchParams.set("start", start.toISOString());
    url.searchParams.set("end", end.toISOString());
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error("gpuai_usage_unavailable");
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        throw new Error(`gpuai_usage_http_${response.status}`);
      }
      throw new Error(response.status >= 500 ? "gpuai_usage_http_5xx" : "gpuai_usage_unavailable");
    }
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error("gpuai_usage_schema_invalid"); }
    const page = parseUsagePage(payload);
    rows.push(...page.data);
    cursor = page.nextCursor;
    pages += 1;
    // Bound upstream work; return partial totals with an explicit completeness flag.
  } while (cursor && pages < 20);

  const totalGpuSeconds = rows.reduce((sum, row) => sum + row.gpu_seconds, 0);
  const totalCostCents = rows.reduce((sum, row) => sum + row.cost_cents, 0);
  return {
    period: { start: start.toISOString(), end: end.toISOString(), days },
    totals: {
      gpuSeconds: totalGpuSeconds,
      gpuHours: Number((totalGpuSeconds / 3600).toFixed(4)),
      costCents: totalCostCents,
      costUsd: Number((totalCostCents / 100).toFixed(2)),
      buckets: rows.length,
    },
    rows,
    complete: cursor === null,
    pagesFetched: pages,
    note: "GPU.ai reports provider-metered instance usage; reconcile metering lag and invoices before setting customer credit allowances.",
  };
}
