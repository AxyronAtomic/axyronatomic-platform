import { createMiddleware } from "hono/factory";

/**
 * Reject oversized request bodies early based on Content-Length when present.
 * Defense-in-depth for JSON APIs; upstream/proxy limits should also be enforced.
 */
export function bodyLimit(maxBytes = 1_000_000) {
  return createMiddleware(async (c, next) => {
    const len = c.req.header("content-length");
    if (len) {
      const n = Number(len);
      if (Number.isFinite(n) && n > maxBytes) {
        const rid = c.res.headers.get("x-request-id") || undefined;
        return c.json({ ok: false, error: "payload_too_large", ...(rid ? { requestId: rid } : {}) }, 413);
      }
    }
    await next();
  });
}
