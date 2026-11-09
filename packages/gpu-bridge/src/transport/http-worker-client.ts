/**
 * Portable worker-side HTTP client (outbound only). Uses fetch/Web standards.
 * NOT validated against a real deployed control plane in this repo state.
 * HTTPS is required except explicit localhost dev mode.
 */
import { sanitizeBaseUrl } from "../communication/protocol.ts";

export interface HttpWorkerClientConfig {
  baseUrl: string; workerSessionId: string; workerToken: string;
  timeoutMs?: number; retries?: number; retryDelayMs?: number; allowInsecureLocalhost?: boolean;
}
export interface FetchLike { (input: string, init?: any): Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }> }

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }
const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export class HttpWorkerClient {
  private baseUrl: string;
  constructor(private cfg: HttpWorkerClientConfig, private fetchImpl: FetchLike = globalThis.fetch as any) {
    this.baseUrl = sanitizeBaseUrl(cfg.baseUrl, !!cfg.allowInsecureLocalhost);
  }
  private headers(idempotencyKey?: string) {
    return {
      authorization: `Bearer ${this.cfg.workerToken}`,
      "x-worker-session-id": this.cfg.workerSessionId,
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    };
  }
  private url(path: string) { return `${this.baseUrl}${path}`; }
  async request(path: string, body: unknown, idempotencyKey?: string) {
    const timeoutMs = this.cfg.timeoutMs ?? 15_000; const retries = this.cfg.retries ?? 2; const retryDelayMs = this.cfg.retryDelayMs ?? 500;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await this.fetchImpl(this.url(path), { method: "POST", headers: this.headers(idempotencyKey), body: JSON.stringify(body), signal: ctrl.signal, redirect: "manual" });
        clearTimeout(t);
        if (res.status >= 300 && res.status < 400) return { ok: false, error: "redirect_not_allowed", status: res.status };
        const data = await res.json().catch(async () => ({ ok: false, error: (await res.text().catch(() => "invalid_response")).slice(0, 200) }));
        if (res.ok) return data;
        lastErr = data;
        // Never retry authn/authz/validation/forbidden/not found conflicts; retry only transient statuses.
        if (res.status === 409 && data?.error === "idempotency_conflict") return data;
        if (!RETRYABLE.has(res.status)) return data;
      } catch (e) { clearTimeout(t); lastErr = e; }
      if (attempt < retries) await sleep(retryDelayMs * (attempt + 1));
    }
    return { ok: false, error: String((lastErr as any)?.error ?? lastErr ?? "request_failed") };
  }
  poll() { return this.request("/api/gpu-bridge/worker/poll", { workerSessionId: this.cfg.workerSessionId }); }
  heartbeat(metrics: unknown) { return this.request("/api/gpu-bridge/worker/heartbeat", { metrics }); }
  reportEnvelope(envelope: unknown, idempotencyKey?: string) {
    const key = idempotencyKey || (envelope as any)?.requestId;
    return this.request("/api/gpu-bridge/worker/report", envelope, key);
  }
}
