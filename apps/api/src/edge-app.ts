import { Hono } from "hono";

export interface EdgeBindings {
  /** Public HTTPS origin of the separately deployed Node API. */
  NODE_API_ORIGIN?: string;
  /**
   * Shared secret sent to the origin as `x-edge-secret`. The Node API must reject
   * requests that do not carry it (see EDGE_ORIGIN_SECRET in apps/api/src/app.ts),
   * otherwise the edge (WAF, rate limits, header hygiene) can be bypassed by
   * calling the origin directly.
   */
  EDGE_ORIGIN_SECRET?: string;
  /** Origin timeout in milliseconds (default 25000, clamped to 1000..120000). */
  ORIGIN_TIMEOUT_MS?: string;
  /** Set to "true" ONLY for local development to allow http://localhost origins. */
  ALLOW_INSECURE_LOCAL_ORIGIN?: string;
}

const edge = new Hono<{ Bindings: EdgeBindings }>();

function edgeRequestId(raw: string | undefined | null): string {
  if (raw && /^[A-Za-z0-9._:-]{8,128}$/.test(raw)) return raw;
  return crypto.randomUUID();
}

function applyEdgeSecurityHeaders(headers: Headers, requestId: string) {
  headers.set("x-request-id", requestId);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  headers.set("x-permitted-cross-domain-policies", "none");
}

function originTimeoutMs(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 25_000;
  return Math.min(120_000, Math.max(1_000, Math.trunc(parsed)));
}

// Client-controlled forwarding headers must never reach the origin: the Node API
// may key rate limiting or audit logs on them.
const STRIPPED_REQUEST_HEADERS = [
  "host", "connection", "content-length",
  "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port", "forwarded", "x-real-ip",
  "x-edge-secret", "x-edge-client-ip",
];

edge.use("*", async (c, next) => {
  const requestId = edgeRequestId(c.req.header("x-request-id"));
  c.set("requestId" as never, requestId as never);
  await next();
  applyEdgeSecurityHeaders(c.res.headers, requestId);
});

edge.get("/api/health", (c) => c.json({
  ok: true,
  service: "AXYRON ATOMIC",
  runtime: "edge",
  nodeApiConfigured: Boolean(c.env.NODE_API_ORIGIN),
}));

// The Edge runtime deliberately does not import application routes, database
// drivers, filesystem adapters, password hashers, or GPU execution modules.
// Stateful/business routes remain in the portable Node API until individually
// migrated and validated. This gateway forwards requests without persisting
// state in the Worker isolate.
edge.all("*", async (c) => {
  const requestId = (c.get as any)("requestId") as string || edgeRequestId(c.req.header("x-request-id"));
  const origin = c.env.NODE_API_ORIGIN;
  if (!origin) {
    return c.json({
      ok: false,
      error: "node_api_origin_not_configured",
      message: "Configure NODE_API_ORIGIN as a Worker secret/variable before routing API traffic.",
      requestId,
    }, 503);
  }

  let upstream: URL;
  try {
    upstream = new URL(origin);
    const localDev = c.env.ALLOW_INSECURE_LOCAL_ORIGIN === "true" &&
      (upstream.hostname === "localhost" || upstream.hostname === "127.0.0.1");
    if (upstream.protocol !== "https:" && !localDev) {
      throw new Error("https_required");
    }
    if (upstream.username || upstream.password || upstream.search || upstream.hash) {
      throw new Error("origin_must_not_contain_credentials_query_or_fragment");
    }
  } catch {
    return c.json({ ok: false, error: "node_api_origin_invalid", requestId }, 500);
  }

  const incoming = new URL(c.req.url);
  upstream.pathname = `${upstream.pathname.replace(/\/$/, "")}${incoming.pathname}`;
  upstream.search = incoming.search;
  const headers = new Headers(c.req.raw.headers);
  const clientIp = c.req.header("cf-connecting-ip");
  for (const name of STRIPPED_REQUEST_HEADERS) headers.delete(name);
  // Rebuild the forwarding chain from the value Cloudflare itself guarantees.
  // `x-edge-client-ip` is a custom header Cloudflare never rewrites on subrequests;
  // the Node API trusts it only for requests that carry a valid x-edge-secret.
  if (clientIp) {
    headers.set("x-forwarded-for", clientIp);
    headers.set("x-edge-client-ip", clientIp);
  }
  if (c.env.EDGE_ORIGIN_SECRET) headers.set("x-edge-secret", c.env.EDGE_ORIGIN_SECRET);
  headers.set("x-request-id", requestId);
  const request = new Request(upstream, {
    method: c.req.method,
    headers,
    body: ["GET", "HEAD"].includes(c.req.method) ? undefined : c.req.raw.body,
    redirect: "manual",
    signal: AbortSignal.timeout(originTimeoutMs(c.env.ORIGIN_TIMEOUT_MS)),
  });
  let response: Response;
  try {
    response = await fetch(request);
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    console.error(JSON.stringify({ level: "error", event: "edge.origin_fetch_failed", requestId, timedOut, errorName: error instanceof Error ? error.name : "unknown" }));
    return c.json({ ok: false, error: timedOut ? "origin_timeout" : "origin_unreachable", requestId }, timedOut ? 504 : 502);
  }
  const outHeaders = new Headers(response.headers);
  // Preserve upstream body/status but enforce edge correlation/security headers.
  applyEdgeSecurityHeaders(outHeaders, requestId);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: outHeaders });
});

export default edge;
