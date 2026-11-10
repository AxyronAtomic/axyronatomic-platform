import type { JobRequest, ProviderAdapter, ProviderQuote, ProviderStartResult } from "../types.ts";

export interface RunpodAdapterConfig {
  apiKey?: string;
  endpointId?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function timeoutSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(Math.min(Math.max(Math.trunc(ms), 1000), 120000));
}

/** RunPod Serverless adapter. Safe-by-default; credentials and endpoint are injected at runtime. */
export class RunpodAdapter implements ProviderAdapter {
  name = "runpod" as const;
  constructor(private cfg: RunpodAdapterConfig = {}) {}
  async quote(_req: JobRequest): Promise<ProviderQuote> {
    if (!this.cfg.apiKey || !this.cfg.endpointId) return { provider: "runpod", compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "runpod_not_configured" };
    return { provider: "runpod", compatible: true, estimatedCredits: 1, estimatedSeconds: 30, reason: "estimate_placeholder_verify_before_production" };
  }
  async start(req: JobRequest): Promise<ProviderStartResult> {
    if (!this.cfg.apiKey || !this.cfg.endpointId) throw new Error("runpod_not_configured");
    const f = this.cfg.fetchImpl ?? fetch;
    const base = (this.cfg.baseUrl || "https://api.runpod.ai/v2").replace(/\/$/, "");
    const res = await f(`${base}/${this.cfg.endpointId}/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json" },
      signal: timeoutSignal(this.cfg.timeoutMs ?? 30000),
      body: JSON.stringify({ input: { prompt: req.prompt, max_tokens: req.maxTokens, temperature: req.temperature ?? 0.2, model_ref: req.modelRef, stream: !!req.stream } }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`runpod_start_failed:${res.status}`);
    const id = data.id ?? data.jobId;
    if (typeof id !== "string" || !id.trim()) throw new Error("runpod_start_missing_job_id");
    return { providerJobId: id, status: String(data.status || "submitted"), endpoint: `${base}/${this.cfg.endpointId}` };
  }
  async cancel(providerJobId: string): Promise<void> {
    if (!this.cfg.apiKey || !this.cfg.endpointId) return;
    const f = this.cfg.fetchImpl ?? fetch;
    const base = (this.cfg.baseUrl || "https://api.runpod.ai/v2").replace(/\/$/, "");
    await f(`${base}/${this.cfg.endpointId}/cancel/${encodeURIComponent(providerJobId)}`, { method: "POST", headers: { authorization: `Bearer ${this.cfg.apiKey}` }, signal: timeoutSignal(this.cfg.timeoutMs ?? 30000) }).catch(() => {});
  }
  async getStatus(providerJobId: string) {
    if (!this.cfg.apiKey || !this.cfg.endpointId) return { status: "not_configured" };
    const f = this.cfg.fetchImpl ?? fetch;
    const base = (this.cfg.baseUrl || "https://api.runpod.ai/v2").replace(/\/$/, "");
    const res = await f(`${base}/${this.cfg.endpointId}/status/${encodeURIComponent(providerJobId)}`, { headers: { authorization: `Bearer ${this.cfg.apiKey}` }, signal: timeoutSignal(this.cfg.timeoutMs ?? 30000) });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`runpod_status_failed:${res.status}`);
    return { status: String(data.status || "unknown"), output: data.output, error: data.error, raw: data };
  }
  async getResult(providerJobId: string) { return this.getStatus(providerJobId); }
}
