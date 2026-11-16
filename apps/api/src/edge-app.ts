import { Hono } from "hono";

export interface EdgeBindings {
  /** Public HTTPS origin of the separately deployed Node API. */
  NODE_API_ORIGIN?: string;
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
    if (upstream.protocol !== "https:" && upstream.hostname !== "localhost" && upstream.hostname !== "127.0.0.1") {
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
  headers.delete("host");
  headers.delete("connection");
  headers.delete("content-length");
  headers.set("x-request-id", requestId);
  const request = new Request(upstream, {
    method: c.req.method,
    headers,
    body: ["GET", "HEAD"].includes(c.req.method) ? undefined : c.req.raw.body,
    redirect: "manual",
  });
  const response = await fetch(request);
  const outHeaders = new Headers(response.headers);
  // Preserve upstream body/status but enforce edge correlation/security headers.
  applyEdgeSecurityHeaders(outHeaders, requestId);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: outHeaders });
});

export default edge;
