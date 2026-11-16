import { createMiddleware } from "hono/factory";

function nowMs() { return Date.now(); }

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
    const entry = {
      level: outcome === "error" || c.res.status >= 400 ? "warn" : "info",
      event: "api.request",
      requestId: c.res.headers.get("x-request-id") || c.req.header("x-request-id") || undefined,
      method: c.req.method,
      path: c.req.path,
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
