/**
 * Productive worker-side HTTP client (outbound only). Uses fetch; runtime must support HTTPS fetch.
 * Not executed/validated against a real deployed control plane in this repo state.
 */
export interface HttpWorkerClientConfig {
  baseUrl: string; workerSessionId: string; workerToken: string; timeoutMs?: number; retries?: number; retryDelayMs?: number;
}
export interface FetchLike { (input: string, init?: any): Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }> }

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

export class HttpWorkerClient {
  constructor(private cfg: HttpWorkerClientConfig, private fetchImpl: FetchLike = globalThis.fetch as any) {}
  private headers() { return { authorization: `Bearer ${this.cfg.workerToken}`, "x-worker-session-id": this.cfg.workerSessionId, "content-type": "application/json" }; }
  private url(path: string) { return `${this.cfg.baseUrl.replace(/\/$/, "")}${path}`; }
  async request(path: string, body: unknown, idempotencyKey?: string) {
    const timeoutMs = this.cfg.timeoutMs ?? 15_000; const retries = this.cfg.retries ?? 2; const retryDelayMs = this.cfg.retryDelayMs ?? 500;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const headers = { ...this.headers(), ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}) };
        const res = await this.fetchImpl(this.url(path), { method: "POST", headers, body: JSON.stringify(body), signal: ctrl.signal });
        clearTimeout(t);
        const data = await res.json().catch(async () => ({ ok: false, error: await res.text().catch(() => "invalid_response") }));
        if (res.ok) return data;
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 409) return data; // no retry on authz/validation except replay/idempotency edge
        lastErr = data;
      } catch (e) { clearTimeout(t); lastErr = e; }
      if (attempt < retries) await sleep(retryDelayMs * (attempt + 1));
    }
    return { ok: false, error: String(lastErr ?? "request_failed") };
  }
  poll() { return this.request("/api/gpu-bridge/worker/poll", { workerSessionId: this.cfg.workerSessionId }); }
  heartbeat(metrics: unknown) { return this.request("/api/gpu-bridge/worker/heartbeat", { metrics }); }
  reportEnvelope(envelope: unknown, idempotencyKey?: string) { return this.request("/api/gpu-bridge/worker/report", envelope, idempotencyKey || (envelope as any)?.requestId); }
}
