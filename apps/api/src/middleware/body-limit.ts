import { createMiddleware } from "hono/factory";

export type BodyLimitOverrides = Readonly<Record<string, number>>;

/**
 * Reject oversized request bodies early based on Content-Length when present.
 * Defense-in-depth for JSON APIs; upstream/proxy limits should also be enforced.
 *
 * Path overrides are exact-match and keep the default limit unchanged for all
 * other routes. This is used for bounded multipart-style JSON transport where
 * the encoded payload is larger than the normal API envelope.
 */
export function bodyLimit(maxBytes = 1_000_000, overrides: BodyLimitOverrides = {}) {
  return createMiddleware(async (c, next) => {
    const len = c.req.header("content-length");
    const effectiveMaxBytes = overrides[c.req.path] ?? maxBytes;

    if (len) {
      const n = Number(len);
      if (Number.isFinite(n) && n > effectiveMaxBytes) {
        const rid = c.res.headers.get("x-request-id") || undefined;
        return c.json({ ok: false, error: "payload_too_large", ...(rid ? { requestId: rid } : {}) }, 413);
      }
    }
    await next();
  });
}
