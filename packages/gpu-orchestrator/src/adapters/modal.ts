import type { JobRequest, ProviderAdapter, ProviderQuote, ProviderStartResult } from "../types.ts";

export interface ModalAdapterConfig {
  /** Modal web endpoint base URL for the deployed AXYRON ATOMIC inference app.
   * Inject via env/config; do not hardcode secrets. Deployment is out of scope here. */
  endpointBaseUrl?: string;
  /** Optional Modal proxy/auth token injected at runtime if endpoint is protected. */
  authToken?: string;
  appName?: string;
  fetchImpl?: typeof fetch;
}

/** Modal adapter (alternative provider). Targets the independent AXYRON ATOMIC 2
 * Modal function (infra/modal/axyron_atomic_inference.py): Qwen2.5-7B-Instruct
 * base + Korzadi/AXYRON-ATOMIC-2 LoRA, not Stable Diffusion.
 * Safe-by-default: incompatible until an authorized endpoint URL is configured. */
export class ModalAdapter implements ProviderAdapter {
  name = "modal" as const;
  constructor(private cfg: ModalAdapterConfig = {}) {}
  async quote(req: JobRequest): Promise<ProviderQuote> {
    if (!this.cfg.endpointBaseUrl) {
      return { provider: "modal", compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "modal_endpoint_not_configured_awaiting_authorized_deploy" };
    }
    // Model is 7B+LoRA (verified). Exact VRAM/cost/latency still require
    // authorized benchmarking; estimate is a placeholder guardrail.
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
      body: JSON.stringify({ prompt: req.prompt, max_tokens: req.maxTokens, temperature: req.temperature ?? 0.2, stream: !!req.stream, model_ref: req.modelRef, user_id: req.userId }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`modal_start_failed:${res.status}`);
    return { providerJobId: String(data.job_id || data.id || `modal:${Date.now()}`), status: data.status || "submitted", endpoint: url };
  }
  async cancel(_providerJobId: string): Promise<void> {
    // Modal web endpoint cancellation depends on deployment design; no-op until
    // authorized implementation exposes a cancel/job API.
  }
  async getStatus(_providerJobId: string) {
    if (!this.cfg.endpointBaseUrl) return { status: "not_configured", error: "modal_endpoint_not_configured" };
    // Contract placeholder: real status endpoint depends on authorized Modal deployment. No paid calls.
    return { status: "unknown", error: "modal_status_endpoint_not_validated_pending_authorized_deploy" };
  }
  async getResult(providerJobId: string) { return this.getStatus(providerJobId); }
}
