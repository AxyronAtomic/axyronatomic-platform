import { Hono } from "hono";

export interface EdgeBindings {
  /** Public HTTPS origin of the separately deployed Node API. */
  NODE_API_ORIGIN?: string;
}

const edge = new Hono<{ Bindings: EdgeBindings }>();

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
  const origin = c.env.NODE_API_ORIGIN;
  if (!origin) {
    return c.json({
      ok: false,
      error: "node_api_origin_not_configured",
      message: "Configure NODE_API_ORIGIN as a Worker secret/variable before routing API traffic.",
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
    return c.json({ ok: false, error: "node_api_origin_invalid" }, 500);
  }

  const incoming = new URL(c.req.url);
  upstream.pathname = `${upstream.pathname.replace(/\/$/, "")}${incoming.pathname}`;
  upstream.search = incoming.search;
  const headers = new Headers(c.req.raw.headers);
  headers.delete("host");
  headers.delete("connection");
  headers.delete("content-length");
  const request = new Request(upstream, {
    method: c.req.method,
    headers,
    body: ["GET", "HEAD"].includes(c.req.method) ? undefined : c.req.raw.body,
    redirect: "manual",
  });
  return fetch(request);
});

export default edge;
