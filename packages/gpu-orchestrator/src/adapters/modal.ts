import type { JobRequest, ProviderAdapter, ProviderQuote, ProviderStartResult } from "../types.ts";

export interface ModalAdapterConfig {
  endpointBaseUrl?: string;
  authToken?: string;
  appName?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function timeoutSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(Math.min(Math.max(Math.trunc(ms), 1000), 120000));
}

/** Modal adapter for the separately hosted AXYRON ATOMIC 2 inference endpoint. */
export class ModalAdapter implements ProviderAdapter {
  name = "modal" as const;
  constructor(private cfg: ModalAdapterConfig = {}) {}
  async quote(_req: JobRequest): Promise<ProviderQuote> {
    if (!this.cfg.endpointBaseUrl) return { provider: "modal", compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "modal_endpoint_not_configured_awaiting_authorized_deploy" };
    return { provider: "modal", compatible: true, estimatedCredits: 1, estimatedSeconds: 20, vramGb: 24, reason: "estimate_placeholder_verify_gpu_cost_before_production" };
  }
  async start(req: JobRequest): Promise<ProviderStartResult> {
    if (!this.cfg.endpointBaseUrl) throw new Error("modal_endpoint_not_configured");
    const f = this.cfg.fetchImpl ?? fetch;
    const url = `${this.cfg.endpointBaseUrl.replace(/\/$/, "")}/infer`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.cfg.authToken) headers.authorization = `Bearer ${this.cfg.authToken}`;
    const res = await f(url, {
      method: "POST",
      headers,
      signal: timeoutSignal(this.cfg.timeoutMs ?? 30000),
      body: JSON.stringify({ prompt: req.prompt, max_tokens: req.maxTokens, temperature: req.temperature ?? 0.2, stream: !!req.stream, model_ref: req.modelRef, user_id: req.userId }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`modal_start_failed:${res.status}`);
    const id = data.job_id ?? data.id;
    if (typeof id !== "string" || !id.trim()) throw new Error("modal_start_missing_job_id");
    return { providerJobId: id, status: String(data.status || "submitted"), endpoint: url };
  }
  async cancel(_providerJobId: string): Promise<void> {
    // No cancellation API is assumed until the deployed endpoint contract is verified.
  }
  async getStatus(_providerJobId: string) {
    if (!this.cfg.endpointBaseUrl) return { status: "not_configured", error: "modal_endpoint_not_configured" };
    return { status: "unknown", error: "modal_status_endpoint_not_validated_pending_authorized_deploy" };
  }
  async getResult(providerJobId: string) { return this.getStatus(providerJobId); }
}
