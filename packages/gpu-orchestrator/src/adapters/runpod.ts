import type { JobRequest, ProviderAdapter, ProviderQuote, ProviderStartResult } from "../types.ts";

export interface RunpodAdapterConfig {
  apiKey?: string; // injected from env/secret manager at runtime; never hardcode
  endpointId?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** RunPod Serverless adapter (alternative provider). Implementation is safe-by-default:
 * without explicit endpoint/config it reports incompatible. Real job submission
 * requires authorized credentials and cost approval. */
export class RunpodAdapter implements ProviderAdapter {
  name = "runpod" as const;
  constructor(private cfg: RunpodAdapterConfig = {}) {}
  async quote(_req: JobRequest): Promise<ProviderQuote> {
    if (!this.cfg.apiKey || !this.cfg.endpointId) {
      return { provider: "runpod", compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "runpod_not_configured" };
    }
    // Placeholder estimate only; replace with verified pricing/latency telemetry.
    return { provider: "runpod", compatible: true, estimatedCredits: 1, estimatedSeconds: 30, reason: "estimate_placeholder_verify_before_production" };
  }
  async start(req: JobRequest): Promise<ProviderStartResult> {
    if (!this.cfg.apiKey || !this.cfg.endpointId) throw new Error("runpod_not_configured");
    const f = this.cfg.fetchImpl ?? fetch;
    const base = (this.cfg.baseUrl || "https://api.runpod.ai/v2").replace(/\/$/, "");
    const res = await f(`${base}/${this.cfg.endpointId}/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ input: { prompt: req.prompt, max_tokens: req.maxTokens, temperature: req.temperature ?? 0.2, model_ref: req.modelRef, stream: !!req.stream } }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`runpod_start_failed:${res.status}`);
    return { providerJobId: String(data.id || data.jobId || "unknown"), status: String(data.status || "submitted"), endpoint: `${base}/${this.cfg.endpointId}` };
  }
  async cancel(providerJobId: string): Promise<void> {
    if (!this.cfg.apiKey || !this.cfg.endpointId) return;
    const f = this.cfg.fetchImpl ?? fetch;
    const base = (this.cfg.baseUrl || "https://api.runpod.ai/v2").replace(/\/$/, "");
    await f(`${base}/${this.cfg.endpointId}/cancel/${providerJobId}`, { method: "POST", headers: { authorization: `Bearer ${this.cfg.apiKey}` } }).catch(() => {});
  }
  async getStatus(providerJobId: string) {
    if (!this.cfg.apiKey || !this.cfg.endpointId) return { status: "not_configured" };
    const f = this.cfg.fetchImpl ?? fetch;
    const base = (this.cfg.baseUrl || "https://api.runpod.ai/v2").replace(/\/$/, "");
    const res = await f(`${base}/${this.cfg.endpointId}/status/${providerJobId}`, { headers: { authorization: `Bearer ${this.cfg.apiKey}` } });
    const data: any = await res.json().catch(() => ({}));
    return { status: String(data.status || res.status), output: data.output, error: data.error, raw: data };
  }
  async getResult(providerJobId: string) { return this.getStatus(providerJobId); }
}
