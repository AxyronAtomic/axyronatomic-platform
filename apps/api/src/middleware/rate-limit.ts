import { createHash } from "node:crypto";
import { createMiddleware } from "hono/factory";
import { state } from "../lib/state.ts";
import { isProductionEnvironment, isTruthyFlag } from "../lib/env.ts";

type RateLimitOptions = {
  bucket: string;
  limit: number;
  windowMs: number;
  key?: (c: any) => string;
};

const localBuckets = new Map<string, { windowStart: number; count: number }>();

export function fixedWindow(nowMs: number, windowMs: number) {
  return Math.floor(nowMs / windowMs) * windowMs;
}

export function trustedClientAddress(c: any): string | null {
  // Forwarded headers are attacker-controlled unless the edge proxy is
  // configured to strip incoming copies and set the canonical client address.
  if (!isTruthyFlag(process.env.TRUST_PROXY_HEADERS)) return null;
  // When EDGE_ORIGIN_SECRET is configured, app.ts rejects every request (except
  // /api/health) that does not carry the matching x-edge-secret, so the header
  // below can only have been set by our own edge gateway. Cloudflare may rewrite
  // cf-connecting-ip on Worker subrequests, which is why the edge also sends this one.
  const edgeAuthenticated = Boolean(process.env.EDGE_ORIGIN_SECRET);
  const forwarded = (edgeAuthenticated ? c.req.header("x-edge-client-ip") : undefined) ||
    c.req.header("cf-connecting-ip") || c.req.header("x-real-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (!forwarded || forwarded.length > 128 || /[\\r\\n]/.test(forwarded)) return null;
  return forwarded;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

async function consumeDistributed(key: string, nowMs: number, windowMs: number) {
  const now = new Date(nowMs);
  const start = new Date(fixedWindow(nowMs, windowMs));
  const expires = new Date(start.getTime() + windowMs * 2);
  const result = await state.pg.query(
    `INSERT INTO rate_limit_buckets(bucket_key,window_start,request_count,expires_at,updated_at)
     VALUES($1,$2,1,$3,$4)
     ON CONFLICT(bucket_key) DO UPDATE SET
       window_start=GREATEST(rate_limit_buckets.window_start, EXCLUDED.window_start),
       request_count=CASE
         WHEN EXCLUDED.window_start > rate_limit_buckets.window_start THEN 1
         WHEN EXCLUDED.window_start = rate_limit_buckets.window_start THEN rate_limit_buckets.request_count+1
         ELSE rate_limit_buckets.request_count
       END,
       expires_at=CASE
         WHEN EXCLUDED.window_start > rate_limit_buckets.window_start THEN EXCLUDED.expires_at
         ELSE rate_limit_buckets.expires_at
       END,
       updated_at=GREATEST(rate_limit_buckets.updated_at, EXCLUDED.updated_at)
     RETURNING request_count`,
    [key, start, expires, now],
  );
  const count = Number(result.rows[0]?.request_count ?? 0);
  // Opportunistic bounded cleanup; never block the request on cleanup failure.
  if (nowMs % 100 === 0) {
    void state.pg.query("DELETE FROM rate_limit_buckets WHERE expires_at < $1", [now]).catch(() => {});
  }
  return count;
}

function consumeLocal(key: string, nowMs: number, windowMs: number) {
  const start = fixedWindow(nowMs, windowMs);
  const current = localBuckets.get(key);
  const next = !current || current.windowStart !== start
    ? { windowStart: start, count: 1 }
    : { windowStart: start, count: current.count + 1 };
  localBuckets.set(key, next);
  if (localBuckets.size > 20_000) {
    for (const [k, v] of localBuckets) if (v.windowStart + windowMs * 2 < nowMs) localBuckets.delete(k);
  }
  return next.count;
}

export function rateLimit(options: RateLimitOptions) {
  if (!Number.isInteger(options.limit) || options.limit < 1 || !Number.isInteger(options.windowMs) || options.windowMs < 1000) {
    throw new Error("invalid_rate_limit_configuration");
  }
  return createMiddleware(async (c, next) => {
    const now = Date.now();
    let identity = options.key ? options.key(c) : trustedClientAddress(c);
    if (!identity) {
      // Never collapse every production client into one shared unknown bucket.
      // Configure a trusted edge proxy that strips client-supplied forwarding
      // headers and sets the canonical client address before enabling this.
      if (isProductionEnvironment()) {
        const rid = c.res.headers.get("x-request-id") || undefined;
        return c.json({ ok: false, error: "rate_limit_client_identity_unavailable", ...(rid ? { requestId: rid } : {}) }, 503, { "retry-after": "30" });
      }
      identity = "untrusted-proxy-or-unknown";
    }
    const key = digest(`${options.bucket}:${identity}`);
    let count: number;
    try {
      if (state.mode === "postgres") {
        count = await consumeDistributed(key, now, options.windowMs);
      } else if (!isProductionEnvironment()) {
        // Local-only fallback. It is deliberately unavailable in production.
        count = consumeLocal(key, now, options.windowMs);
      } else {
        const rid = c.res.headers.get("x-request-id") || undefined;
        return c.json({ ok: false, error: "rate_limit_store_unavailable", ...(rid ? { requestId: rid } : {}) }, 503, { "retry-after": "30" });
      }
    } catch {
      // Fail closed in production: a broken shared limiter must not silently
      // degrade to per-process protection.
      if (isProductionEnvironment()) {
        const rid = c.res.headers.get("x-request-id") || undefined;
        return c.json({ ok: false, error: "rate_limit_store_unavailable", ...(rid ? { requestId: rid } : {}) }, 503, { "retry-after": "30" });
      }
      count = consumeLocal(key, now, options.windowMs);
    }
    const remaining = Math.max(0, options.limit - count);
    c.header("x-ratelimit-limit", String(options.limit));
    c.header("x-ratelimit-remaining", String(remaining));
    c.header("x-ratelimit-window", String(Math.ceil(options.windowMs / 1000)));
    if (count > options.limit) {
      const retry = Math.max(1, Math.ceil((fixedWindow(now, options.windowMs) + options.windowMs - now) / 1000));
      const rid = c.res.headers.get("x-request-id") || undefined;
      return c.json({ ok: false, error: "rate_limited", ...(rid ? { requestId: rid } : {}) }, 429, { "retry-after": String(retry) });
    }
    await next();
  });
}

export function resetLocalRateLimitStateForTests() {
  localBuckets.clear();
}
