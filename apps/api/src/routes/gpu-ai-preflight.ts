import { Hono } from "hono";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";
import { isProductionEnvironment, isTestEnvironment } from "../lib/env.ts";
import { isPlausibleApiKey, runGpuAiPreflight, type FetchLike, type PreflightReport } from "../lib/gpuai-preflight.ts";

/**
 * GET /api/admin/gpu-ai/preflight — read-only GPU.ai account/catalog check.
 * Same guard stack as the GPU Bridge admin routes (session auth, admin:read
 * permission, durable admin audit). GET only; there is no mutating route here.
 */
export const gpuAiPreflight = new Hono<Authed>();
gpuAiPreflight.use("*", requireAuth, requireAdmin, auditAdminAccess);

const CACHE_TTL_MS = 10_000;
let cache: { at: number; report: PreflightReport } | undefined;
export function resetGpuAiPreflightCache() { cache = undefined; }

function testFetch(): FetchLike | undefined {
  if (isTestEnvironment() && !isProductionEnvironment()) return (globalThis as any).__axyronTestGpuAiFetch as FetchLike | undefined;
  return undefined;
}

gpuAiPreflight.get("/preflight", async (c) => {
  const rid = c.res.headers.get("x-request-id") || undefined;
  const apiKey = process.env.GPUAI_API_KEY?.trim();
  if (!apiKey) {
    return c.json({ ok: false, error: "gpuai_api_key_not_configured", ...(rid ? { requestId: rid } : {}) }, 503);
  }
  if (!isPlausibleApiKey(apiKey)) {
    return c.json({ ok: false, error: "gpuai_api_key_invalid_format", ...(rid ? { requestId: rid } : {}) }, 503);
  }
  const hook = testFetch();
  // Short cache protects the provider rate limit from repeated admin refreshes.
  if (!hook && cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return c.json(cache.report, cache.report.ok ? 200 : 502);
  }
  const report = await runGpuAiPreflight({ apiKey, fetchImpl: hook });
  if (!hook) cache = { at: Date.now(), report };
  // 502 (not the provider's 401/403) so admin clients never mistake a provider
  // credential problem for an expired platform session.
  return c.json(report, report.ok ? 200 : 502);
});
