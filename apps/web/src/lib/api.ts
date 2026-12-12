export type ApiResult<T = any> = { ok: boolean; status: number; data: T | null; error?: string; requestId?: string };

// Keep local development on the Vite /api proxy; production falls back to the real API
// if VITE_API_BASE was omitted from the web build environment.
const env = ((import.meta as any).env || {}) as Record<string, any>;
const configured = String(env.VITE_API_BASE || "").trim();
// Railway preview domains have no public API hostname; route /api through the
// web server's same-origin preview proxy instead.
const sameOriginPreview = typeof window !== "undefined" && /\.up\.railway\.app$/i.test(window.location.hostname);
export const API_BASE_URL = (sameOriginPreview
  ? ""
  : (configured || (env.DEV ? "" : "https://api.axyronatomic.com"))).replace(/\/+$/, "");

export async function api<T = any>(path: string, opts: RequestInit & { auth?: boolean } = {}): Promise<ApiResult<T> & T> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(opts.headers as Record<string, string> | undefined) };
  if (opts.auth) {
    const t = localStorage.getItem("axyron_token");
    if (t) headers.authorization = `Bearer ${t}`;
  }
  const base = API_BASE_URL;
  try {
    const res = await fetch(base + path, { ...opts, headers });
    const contentType = res.headers.get("content-type") || "";
    const body = contentType.includes("application/json") ? await res.json().catch(() => null) : await res.text().catch(() => null);
    const data = body && typeof body === "object" ? body : body == null ? null : { message: String(body) };
    if (res.status === 401 && opts.auth) { localStorage.removeItem("axyron_token"); localStorage.removeItem("axyron.token"); }
    const error = !res.ok ? String((data as any)?.error || (data as any)?.message || `http_${res.status}`) : undefined;
    return { ...(data as any), ok: res.ok && (data as any)?.ok !== false, status: res.status, data: data as T | null, ...(error ? { error } : {}), requestId: (data as any)?.requestId || res.headers.get("x-request-id") || undefined } as any;
  } catch (e) {
    return { ok: false, status: 0, data: null, error: e instanceof Error ? e.message : "network_error" } as any;
  }
}
