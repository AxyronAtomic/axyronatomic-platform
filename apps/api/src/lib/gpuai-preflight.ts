import { z } from "zod";

/**
 * Read-only GPU.ai account/resource preflight (gate G11 evidence).
 *
 * Hard constraints enforced in this module:
 *  - Only HTTP GET is ever issued, only to a fixed allowlist of documented paths
 *    on a fixed HTTPS origin (no env/user-controlled URL, so the key cannot be
 *    sent elsewhere).
 *  - Nothing here can create/terminate instances, deposit, launch jobs or train.
 *  - The API key is attached only to authenticated endpoints, never to the public
 *    catalog endpoints, and never appears in results, errors or logs.
 *  - Provider bodies/headers/request ids are never forwarded to the caller: only
 *    schema-validated, allowlisted fields and a coarse error code.
 */

export const GPUAI_BASE_URL = "https://api.gpu.ai/v1";
export const GPUAI_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 1_000_000;
const PAGE_LIMIT = 200;
const MAX_PUBLIC_PAGES = 3;
const MAX_PRICING_ROWS_RETURNED = 100;

/** The only provider paths this module may call. All are GET. */
const ALLOWED_PATHS = ["/billing/spending-limit", "/usage", "/instances", "/gpu-types", "/pricing"] as const;
type AllowedPath = (typeof ALLOWED_PATHS)[number];

export type ProviderErrorCode =
  | "provider_unauthorized"
  | "provider_forbidden"
  | "provider_rate_limited"
  | "provider_unavailable"
  | "provider_client_error"
  | "provider_timeout"
  | "provider_network_error"
  | "provider_invalid_response"
  | "provider_response_too_large"
  | "provider_redirect_blocked";

export class GpuAiPreflightError extends Error {
  constructor(public readonly code: ProviderErrorCode, public readonly retryAfterSeconds?: number) {
    // Message is the stable code only: nothing provider-derived or secret.
    super(code);
    this.name = "GpuAiPreflightError";
  }
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface PreflightOptions {
  apiKey: string;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  timeoutMs?: number;
}

/** Reject keys that could break out of a header value or are implausible. */
export function isPlausibleApiKey(key: string | undefined): key is string {
  return typeof key === "string" && key.length >= 8 && key.length <= 256 && /^[\x21-\x7E]+$/.test(key);
}

// ---- Response schemas (unknown fields are stripped, so e.g. instance SSH
// connection details/passwords can never survive parsing) ----

const money = z.number().finite();
const page = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ data: z.array(item).max(1000), next_cursor: z.string().max(2048).nullable().optional() });

const spendingLimitSchema = z.object({
  monthly_limit_dollars: money.nullable().optional(),
  current_month_spend_dollars: money,
  current_day_spend_cents: z.number().int(),
  daily_limit_dollars: money.nullable().optional(),
});
const usageSchema = z.object({
  bucket_start: z.string().max(64),
  gpu_seconds: z.number().int().nonnegative(),
  cost_cents: z.number().int().nonnegative(),
  gpu_type: z.string().max(64).optional(),
  instance_id: z.string().max(128).optional(),
});

const instanceSchema = z.object({
  id: z.string().min(1).max(128),
  status: z.enum(["allocating", "starting", "running", "stopping", "stopped", "terminated", "unreachable", "error"]),
  gpu_type: z.string().max(64),
  gpu_count: z.number().int().nonnegative(),
  region: z.string().max(64),
  tier: z.enum(["spot", "on_demand", "reserved"]),
  price_per_hour: money,
  created_at: z.string().max(64),
});

const gpuTypeSchema = z.object({
  gpu_type: z.string().min(1).max(64),
  vram_gb: z.number().int().nonnegative(),
  architecture: z.string().max(64).optional(),
});

const pricingSchema = z.object({
  gpu_type: z.string().min(1).max(64),
  gpu_count: z.number().int().positive(),
  region: z.string().max(64),
  tier: z.enum(["spot", "on_demand"]),
  price_per_hour: money.nonnegative(),
  available: z.number().int().nonnegative(),
  community: z.boolean().optional(),
  instant_boot: z.boolean().optional(),
});

// ---- Transport ----

async function readCapped(res: Response): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new GpuAiPreflightError("provider_response_too_large");
  if (!res.body) {
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) throw new GpuAiPreflightError("provider_response_too_large");
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new GpuAiPreflightError("provider_response_too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function retryAfter(res: Response): number | undefined {
  const n = Number(res.headers.get("retry-after") ?? "");
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.ceil(n), 3600) : undefined;
}

function mapStatus(res: Response): GpuAiPreflightError {
  const s = res.status;
  if (s === 401) return new GpuAiPreflightError("provider_unauthorized");
  if (s === 403) return new GpuAiPreflightError("provider_forbidden");
  if (s === 429) return new GpuAiPreflightError("provider_rate_limited", retryAfter(res));
  if (s >= 500) return new GpuAiPreflightError("provider_unavailable");
  if (s >= 300 && s < 400) return new GpuAiPreflightError("provider_redirect_blocked");
  return new GpuAiPreflightError("provider_client_error");
}

/** Single GET. `auth` controls whether the key is attached. */
async function providerGet<T extends z.ZodTypeAny>(
  opts: PreflightOptions,
  path: AllowedPath,
  query: Record<string, string>,
  schema: T,
  auth: boolean,
): Promise<z.output<T>> {
  if (!ALLOWED_PATHS.includes(path)) throw new GpuAiPreflightError("provider_client_error");
  const base = opts.baseUrl ?? GPUAI_BASE_URL;
  const qs = new URLSearchParams(query).toString();
  const url = `${base}${path}${qs ? `?${qs}` : ""}`;
  const headers: Record<string, string> = { accept: "application/json" };
  if (auth) headers.authorization = `Bearer ${opts.apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? GPUAI_TIMEOUT_MS);
  try {
    const res = await (opts.fetchImpl ?? (fetch as FetchLike))(url, {
      method: "GET",
      headers,
      redirect: "manual", // never follow: a redirect could carry the bearer token elsewhere
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      throw mapStatus(res);
    }
    const text = await readCapped(res);
    let json: unknown;
    try { json = JSON.parse(text); } catch { throw new GpuAiPreflightError("provider_invalid_response"); }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new GpuAiPreflightError("provider_invalid_response");
    return parsed.data;
  } catch (err) {
    if (err instanceof GpuAiPreflightError) throw err;
    if (controller.signal.aborted) throw new GpuAiPreflightError("provider_timeout");
    // Network/TLS/other: the underlying message may contain URL or header detail; drop it.
    throw new GpuAiPreflightError("provider_network_error");
  } finally {
    clearTimeout(timer);
  }
}

async function collectPages<T extends z.ZodTypeAny>(
  opts: PreflightOptions, path: AllowedPath, schema: T, auth: boolean, maxPages: number, extra: Record<string, string> = {},
): Promise<{ items: z.output<T>[]; truncated: boolean }> {
  const items: z.output<T>[] = [];
  let cursor: string | null | undefined;
  for (let i = 0; i < maxPages; i++) {
    const query: Record<string, string> = { limit: String(PAGE_LIMIT), ...extra };
    if (cursor) query.cursor = cursor;
    const body = await providerGet(opts, path, query, page(schema), auth);
    items.push(...(body.data as z.output<T>[]));
    cursor = body.next_cursor;
    if (!cursor) return { items, truncated: false };
  }
  return { items, truncated: true };
}

// ---- Public result shape ----

export type CheckResult<T> =
  | { status: "ok"; data: T }
  | { status: "error"; error: ProviderErrorCode; retryAfterSeconds?: number };

export interface PreflightReport {
  ok: boolean;
  readOnly: true;
  provider: "gpu.ai";
  checkedAt: string;
  checks: {
    spendingLimit: CheckResult<{ monthlyLimitDollars: number | null; monthSpendDollars: number; daySpendCents: number; dailyLimitDollars: number | null }>;
    usage: CheckResult<{ totalGpuSeconds: number; totalCostCents: number; truncated: boolean; items: Array<{ bucketStart: string; gpuSeconds: number; costCents: number; gpuType?: string; instanceId?: string }> }>;
    instances: CheckResult<{ total: number; truncated: boolean; liveCount: number; liveBurnPerHour: number; items: Array<{ id: string; status: string; gpuType: string; gpuCount: number; region: string; tier: string; pricePerHour: number }> }>;
    gpuTypes: CheckResult<{ total: number; truncated: boolean; items: Array<{ gpuType: string; vramGb: number; architecture?: string }> }>;
    pricing: CheckResult<{ totalOffers: number; truncated: boolean; items: Array<{ gpuType: string; gpuCount: number; region: string; tier: string; pricePerHour: number; available: number; community?: boolean }> }>;
  };
}

async function guard<T>(fn: () => Promise<T>): Promise<CheckResult<T>> {
  try {
    return { status: "ok", data: await fn() };
  } catch (err) {
    if (err instanceof GpuAiPreflightError) {
      return { status: "error", error: err.code, ...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {}) };
    }
    return { status: "error", error: "provider_network_error" };
  }
}

const LIVE = new Set(["allocating", "starting", "running", "stopping", "unreachable"]);

/** Runs the five read-only checks. Never throws; each check reports its own outcome. */
export async function runGpuAiPreflight(opts: PreflightOptions): Promise<PreflightReport> {
  if (!isPlausibleApiKey(opts.apiKey)) throw new GpuAiPreflightError("provider_unauthorized");
  const [spendingLimit, usage, instances, gpuTypes, pricing] = await Promise.all([
    guard(async () => {
      const b = await providerGet(opts, "/billing/spending-limit", {}, spendingLimitSchema, true);
      return { monthlyLimitDollars: b.monthly_limit_dollars ?? null, monthSpendDollars: b.current_month_spend_dollars, daySpendCents: b.current_day_spend_cents, dailyLimitDollars: b.daily_limit_dollars ?? null };
    }),
    guard(async () => {
      const { items, truncated } = await collectPages(opts, "/usage", usageSchema, true, 3, { bucket: "day" });
      return { totalGpuSeconds: items.reduce((sum, item) => sum + item.gpu_seconds, 0), totalCostCents: items.reduce((sum, item) => sum + item.cost_cents, 0), truncated, items: items.slice(0, 100).map((item) => ({ bucketStart: item.bucket_start, gpuSeconds: item.gpu_seconds, costCents: item.cost_cents, ...(item.gpu_type ? { gpuType: item.gpu_type } : {}), ...(item.instance_id ? { instanceId: item.instance_id } : {}) })) };
    }),
    guard(async () => {
      const { items, truncated } = await collectPages(opts, "/instances", instanceSchema, true, 3);
      const live = items.filter((i) => LIVE.has(i.status));
      return {
        total: items.length, truncated, liveCount: live.length,
        liveBurnPerHour: Math.round(live.reduce((s, i) => s + i.price_per_hour, 0) * 100) / 100,
        items: items.slice(0, 50).map((i) => ({ id: i.id, status: i.status, gpuType: i.gpu_type, gpuCount: i.gpu_count, region: i.region, tier: i.tier, pricePerHour: i.price_per_hour })),
      };
    }),
    guard(async () => {
      const { items, truncated } = await collectPages(opts, "/gpu-types", gpuTypeSchema, false, MAX_PUBLIC_PAGES);
      return { total: items.length, truncated, items: items.map((g) => ({ gpuType: g.gpu_type, vramGb: g.vram_gb, ...(g.architecture ? { architecture: g.architecture } : {}) })) };
    }),
    guard(async () => {
      const { items, truncated } = await collectPages(opts, "/pricing", pricingSchema, false, MAX_PUBLIC_PAGES);
      const sorted = items.filter((p) => p.available > 0).sort((a, b) => a.price_per_hour / a.gpu_count - b.price_per_hour / b.gpu_count);
      return {
        totalOffers: items.length, truncated,
        items: sorted.slice(0, MAX_PRICING_ROWS_RETURNED).map((p) => ({ gpuType: p.gpu_type, gpuCount: p.gpu_count, region: p.region, tier: p.tier, pricePerHour: p.price_per_hour, available: p.available, ...(p.community !== undefined ? { community: p.community } : {}) })),
      };
    }),
  ]);
  const checks = { spendingLimit, usage, instances, gpuTypes, pricing };
  return {
    ok: Object.values(checks).every((c) => c.status === "ok"),
    readOnly: true, provider: "gpu.ai", checkedAt: new Date().toISOString(), checks,
  };
}
