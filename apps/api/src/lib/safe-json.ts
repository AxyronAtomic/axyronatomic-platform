import type { Context } from "hono";

export type SafeJsonError = "invalid_json" | "payload_too_large" | "payload_read_error";

export type SafeJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; error: SafeJsonError };

const DEFAULT_MAX_JSON_BYTES = 1_000_000;

function contentLengthExceeded(c: Context, maxBytes: number): boolean {
  const len = c.req.header("content-length");
  if (!len) return false;
  const n = Number(len);
  return Number.isFinite(n) && n > maxBytes;
}

export function resolveMaxJsonBytes(override?: number): number {
  const envValue = Number(process.env.API_MAX_BODY_BYTES);
  const candidate = override ?? (Number.isFinite(envValue) && envValue > 0 ? envValue : DEFAULT_MAX_JSON_BYTES);
  if (!Number.isFinite(candidate) || candidate <= 0) return DEFAULT_MAX_JSON_BYTES;
  return Math.min(Math.floor(candidate), 50_000_000);
}

/**
 * Safely parse JSON bodies with a hard byte limit. Uses Content-Length when
 * present and verifies actual UTF-8 byte size for cases without/with misleading
 * Content-Length. Never returns raw parser internals; callers should map errors
 * to stable API responses.
 */
export async function readJsonBodySafe(c: Context, maxBytes = resolveMaxJsonBytes()): Promise<SafeJsonResult> {
  if (contentLengthExceeded(c, maxBytes)) return { ok: false, error: "payload_too_large" };
  let text: string;
  try {
    text = await c.req.text();
  } catch {
    return { ok: false, error: "payload_read_error" };
  }
  try {
    const size = new TextEncoder().encode(text).byteLength;
    if (size > maxBytes) return { ok: false, error: "payload_too_large" };
  } catch {
    return { ok: false, error: "payload_read_error" };
  }
  if (text.trim() === "") return { ok: true, data: null };
  try {
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, error: "invalid_json" };
  }
}

export function jsonErrorStatus(error: SafeJsonError): 400 | 413 {
  return error === "payload_too_large" ? 413 : 400;
}

export async function jsonErrorResponse(c: Context, error: SafeJsonError) {
  const rid = c.res.headers.get("x-request-id") || undefined;
  return c.json({ ok: false, error, ...(rid ? { requestId: rid } : {}) }, jsonErrorStatus(error));
}
