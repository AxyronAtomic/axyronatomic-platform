/**
 * Lightweight in-process operational metrics. No PII, secrets, paths, or labels
 * that could leak sensitive resources. Intended for local/staging observability;
 * production should export to an approved metrics backend.
 */
type StatusClass = "1xx" | "2xx" | "3xx" | "4xx" | "5xx" | "other";

export interface RequestMetricSample {
  status: number;
  durationMs: number;
}

export interface MetricsSnapshot {
  startedAt: string;
  uptimeSec: number;
  requestsTotal: number;
  errorsTotal: number;
  requestDurationMs: { total: number; avg: number; max: number };
  requestsByStatusClass: Record<StatusClass, number>;
}

const startedAt = Date.now();
let requestsTotal = 0;
let errorsTotal = 0;
let durationTotalMs = 0;
let durationMaxMs = 0;
const requestsByStatusClass: Record<StatusClass, number> = { "1xx": 0, "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 };

function statusClass(status: number): StatusClass {
  if (status >= 100 && status < 200) return "1xx";
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status >= 400 && status < 500) return "4xx";
  if (status >= 500 && status < 600) return "5xx";
  return "other";
}

export function recordRequestMetric(sample: RequestMetricSample): void {
  requestsTotal += 1;
  const cls = statusClass(sample.status);
  requestsByStatusClass[cls] += 1;
  if (sample.status >= 500) errorsTotal += 1;
  const d = Number.isFinite(sample.durationMs) && sample.durationMs >= 0 ? sample.durationMs : 0;
  durationTotalMs += d;
  if (d > durationMaxMs) durationMaxMs = d;
}

export function getMetricsSnapshot(): MetricsSnapshot {
  return {
    startedAt: new Date(startedAt).toISOString(),
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    requestsTotal,
    errorsTotal,
    requestDurationMs: {
      total: Math.round(durationTotalMs),
      avg: requestsTotal ? Math.round((durationTotalMs / requestsTotal) * 100) / 100 : 0,
      max: Math.round(durationMaxMs),
    },
    requestsByStatusClass: { ...requestsByStatusClass },
  };
}

export function resetMetricsForTests(): void {
  requestsTotal = 0;
  errorsTotal = 0;
  durationTotalMs = 0;
  durationMaxMs = 0;
  for (const k of Object.keys(requestsByStatusClass) as StatusClass[]) requestsByStatusClass[k] = 0;
}
