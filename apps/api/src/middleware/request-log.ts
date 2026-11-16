import { createMiddleware } from "hono/factory";
import { recordRequestMetric } from "../lib/metrics.ts";

function nowMs() { return Date.now(); }

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const HEXISH_ID_RE = /\b[0-9a-f]{16,}\b/gi;

/** Redact resource identifiers from paths to reduce log cardinality and avoid leaking IDs. */
export function redactLogPath(path: string): string {
  return path.replace(UUID_RE, ":id").replace(HEXISH_ID_RE, ":id");
}

/** Structured per-request completion log. Never logs bodies, auth tokens, cookies, or query secrets. */
export const requestLog = createMiddleware(async (c, next) => {
  const start = nowMs();
  let outcome: "ok" | "error" = "ok";
  try {
    await next();
    if (c.res.status >= 500) outcome = "error";
  } catch (e) {
    outcome = "error";
    throw e;
  } finally {
    const user = typeof (c as any).get === "function" ? (c as any).get("user") : undefined;
    const durationMs = Math.max(0, nowMs() - start);
    try {
      recordRequestMetric({ status: c.res.status || 500, durationMs });
    } catch {
      // Metrics must never break request handling.
    }
    const entry = {
      level: outcome === "error" || c.res.status >= 400 ? "warn" : "info",
      event: "api.request",
      requestId: c.res.headers.get("x-request-id") || c.req.header("x-request-id") || undefined,
      method: c.req.method,
      path: redactLogPath(c.req.path),
      status: c.res.status,
      durationMs,
      ...(user?.id ? { actorId: String(user.id) } : {}),
      ...(user?.role ? { actorRole: String(user.role) } : {}),
    };
    try {
      console.log(JSON.stringify(entry));
    } catch {
      // Logging must never break request handling.
    }
  }
});
