export type QvaPayAuth =
  | { mode: "app"; appId: string; appSecret: string }
  | { mode: "user"; token: string };

export interface QvaPayClientOptions {
  baseUrl?: string;
  auth: QvaPayAuth;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class QvaPayClient {
  private baseUrl: string;
  private auth: QvaPayAuth;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(opts: QvaPayClientOptions) {
    this.baseUrl = (opts.baseUrl || "https://api.qvapay.com").replace(/\/$/, "");
    this.auth = opts.auth;
    this.timeoutMs = opts.timeoutMs ?? 15000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { "content-type": "application/json", accept: "application/json", ...extra };
    if (this.auth.mode === "app") {
      h["app-id"] = this.auth.appId;
      h["app-secret"] = this.auth.appSecret;
    } else {
      h.authorization = `Bearer ${this.auth.token}`;
    }
    return h;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: T }> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`, {
        method,
        headers: this.headers(),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      return { ok: res.ok, status: res.status, data };
    } finally {
      clearTimeout(t);
    }
  }

  // Endpoints below follow QvaPay docs patterns; verify exact request/response fields against current official docs before production.
  async getBalanceV2() { return this.request("POST", "/v2/balance"); }
  async getInfoV2() { return this.request("POST", "/v2/info"); }
  async createInvoiceV2(payload: Record<string, unknown>) { return this.request("POST", "/v2/create_invoice", payload); }
}

export function qvapayAuthFromEnv(env: Record<string, string | undefined>): QvaPayAuth | null {
  const appId = env.QVPAY_APP_ID?.trim();
  const appSecret = env.QVPAY_APP_SECRET?.trim();
  if (appId && appSecret) return { mode: "app", appId, appSecret };
  const token = env.QVPAY_USER_TOKEN?.trim();
  if (token) return { mode: "user", token };
  return null;
}
