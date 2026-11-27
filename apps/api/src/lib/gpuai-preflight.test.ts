import test from "node:test";
import assert from "node:assert/strict";
import { GPUAI_BASE_URL, isPlausibleApiKey, runGpuAiPreflight, type FetchLike } from "./gpuai-preflight.ts";

const KEY = "test-only-placeholder-key-123456789";
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const spendingLimit = { monthly_limit_dollars: 100, current_month_spend_dollars: 12, current_day_spend_cents: 250, daily_limit_dollars: 20 };
const instance = { id: "ins_1", status: "running", gpu_type: "h100_sxm", gpu_count: 1, region: "US", tier: "on_demand", price_per_hour: 2.99, created_at: "2026-05-08T17:00:00Z",
  connection: { hostname: "ssh.gpu.ai", port: 1, ssh_command: "ssh SECRET-CONN", app_password: "SECRET-PASSWORD" } };
const gpuType = { gpu_type: "h100_sxm", vram_gb: 80, architecture: "Hopper" };
const offer = { gpu_type: "h100_sxm", gpu_count: 1, region: "US", tier: "on_demand", price_per_hour: 2.99, available: 14, instant_boot: true };

function router(overrides: Record<string, () => Response | Promise<Response>> = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const path = new URL(url).pathname.replace(/^\/v1/, "");
    if (overrides[path]) return overrides[path]();
    if (path === "/billing/spending-limit") return json(spendingLimit);
    if (path === "/usage") return json({ data: [{ bucket_start: "2026-11-27T00:00:00Z", gpu_seconds: 60, cost_cents: 2 }], next_cursor: null });
    if (path === "/instances") return json({ data: [instance], next_cursor: null });
    if (path === "/gpu-types") return json({ data: [gpuType], next_cursor: null });
    if (path === "/pricing") return json({ data: [offer], next_cursor: null });
    return json({}, 404);
  };
  return { calls, fetchImpl };
}

test("happy path: only GET to allowlisted paths, key only on authenticated ones, no secrets in output", async () => {
  const { calls, fetchImpl } = router();
  const report = await runGpuAiPreflight({ apiKey: KEY, fetchImpl });
  assert.equal(report.ok, true);
  assert.equal(report.readOnly, true);
  assert.equal(calls.length, 5);
  for (const c of calls) {
    assert.equal(c.init.method, "GET");
    assert.equal(c.init.body, undefined);
    assert.equal(c.init.redirect, "manual");
    assert.ok(c.url.startsWith(GPUAI_BASE_URL + "/"));
  }
  const auth = Object.fromEntries(calls.map((c) => [new URL(c.url).pathname, (c.init.headers as Record<string, string>).authorization]));
  assert.equal(auth["/v1/billing/spending-limit"], `Bearer ${KEY}`);
  assert.equal(auth["/v1/instances"], `Bearer ${KEY}`);
  assert.equal(auth["/v1/usage"], `Bearer ${KEY}`);
  assert.equal(auth["/v1/gpu-types"], undefined);
  assert.equal(auth["/v1/pricing"], undefined);
  const out = JSON.stringify(report);
  for (const s of [KEY, "SECRET-PASSWORD", "SECRET-CONN", "ssh.gpu.ai", "4242"]) assert.ok(!out.includes(s), `leaked ${s}`);
  assert.equal(report.checks.spendingLimit.status === "ok" && report.checks.spendingLimit.data.monthSpendDollars, 12);
  assert.equal(report.checks.usage.status === "ok" && report.checks.usage.data.totalCostCents, 2);
  assert.equal(report.checks.instances.status === "ok" && report.checks.instances.data.liveCount, 1);
  assert.equal(report.checks.pricing.status === "ok" && report.checks.pricing.data.items[0].gpuType, "h100_sxm");
});

test("no non-GET method is ever used even when every endpoint fails", async () => {
  const methods = new Set<string>();
  const fetchImpl: FetchLike = async (_u, init) => { methods.add(String(init.method)); return json({}, 500); };
  await runGpuAiPreflight({ apiKey: KEY, fetchImpl });
  assert.deepEqual([...methods], ["GET"]);
});

for (const [status, code] of [[401, "provider_unauthorized"], [403, "provider_forbidden"], [429, "provider_rate_limited"], [500, "provider_unavailable"], [503, "provider_unavailable"], [400, "provider_client_error"], [302, "provider_redirect_blocked"]] as const) {
  test(`HTTP ${status} maps to ${code} without provider detail`, async () => {
    const leak = { type: "x", detail: `provider leaked ${KEY} internal-host.corp`, request_id: "REQID-LEAK" };
    const { fetchImpl } = router({ "/billing/spending-limit": () => json(leak, status, status === 429 ? { "retry-after": "7" } : status === 302 ? { location: "https://evil.example/" } : {}) });
    const report = await runGpuAiPreflight({ apiKey: KEY, fetchImpl });
    assert.equal(report.ok, false);
    const b = report.checks.spendingLimit;
    assert.equal(b.status, "error");
    assert.equal(b.status === "error" && b.error, code);
    if (status === 429) assert.equal(b.status === "error" && b.retryAfterSeconds, 7);
    const out = JSON.stringify(report);
    for (const s of [KEY, "internal-host", "REQID-LEAK", "evil.example"]) assert.ok(!out.includes(s));
    assert.equal(report.checks.pricing.status, "ok", "other checks are independent");
  });
}

test("schema violations are rejected as provider_invalid_response", async () => {
  const { fetchImpl } = router({
    "/billing/spending-limit": () => json({ current_month_spend_dollars: "lots", current_day_spend_cents: 1 }),
    "/instances": () => json({ data: [{ ...instance, status: "weird" }] }),
    "/gpu-types": () => new Response("<html>not json</html>", { status: 200 }),
    "/pricing": () => json({ data: [{ ...offer, price_per_hour: -1 }] }),
  });
  const report = await runGpuAiPreflight({ apiKey: KEY, fetchImpl });
  assert.equal(report.checks.spendingLimit.status === "error" && report.checks.spendingLimit.error, "provider_invalid_response");
  assert.equal(report.checks.instances.status === "error" && report.checks.instances.error, "provider_invalid_response");
  assert.equal(report.checks.gpuTypes.status === "error" && report.checks.gpuTypes.error, "provider_invalid_response");
  assert.equal(report.checks.pricing.status === "error" && report.checks.pricing.error, "provider_invalid_response");
});

test("timeout aborts the request and reports provider_timeout", async () => {
  const fetchImpl: FetchLike = (_u, init) => new Promise((_res, rej) => {
    init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
  });
  const report = await runGpuAiPreflight({ apiKey: KEY, fetchImpl, timeoutMs: 20 });
  assert.equal(report.ok, false);
  for (const c of Object.values(report.checks)) assert.equal(c.status === "error" && c.error, "provider_timeout");
});

test("network errors never leak their message (which may contain the key or URL)", async () => {
  const fetchImpl: FetchLike = async () => { throw new Error(`connect ECONNREFUSED 10.0.0.1 Authorization: Bearer ${KEY}`); };
  const report = await runGpuAiPreflight({ apiKey: KEY, fetchImpl });
  const out = JSON.stringify(report);
  assert.ok(!out.includes(KEY) && !out.includes("10.0.0.1"));
  assert.equal(report.checks.spendingLimit.status === "error" && report.checks.spendingLimit.error, "provider_network_error");
});

test("oversized responses are rejected", async () => {
  const { fetchImpl } = router({ "/pricing": () => new Response("x".repeat(1_100_000), { status: 200 }) });
  const report = await runGpuAiPreflight({ apiKey: KEY, fetchImpl });
  assert.equal(report.checks.pricing.status === "error" && report.checks.pricing.error, "provider_response_too_large");
});

test("pagination follows cursors for public catalogs and flags truncation", async () => {
  let n = 0;
  const { fetchImpl, calls } = router({ "/gpu-types": () => json({ data: [{ ...gpuType, gpu_type: `g${n++}` }], next_cursor: "more" }) });
  const report = await runGpuAiPreflight({ apiKey: KEY, fetchImpl });
  const g = report.checks.gpuTypes;
  assert.ok(g.status === "ok" && g.data.truncated && g.data.total === 3);
  assert.ok(calls.some((c) => c.url.includes("cursor=more")));
});

test("implausible keys are rejected before any network call", async () => {
  assert.equal(isPlausibleApiKey("short"), false);
  assert.equal(isPlausibleApiKey("has space in key 12345"), false);
  assert.equal(isPlausibleApiKey("abc\r\nX-Evil: 1 12345678"), false);
  let called = false;
  await assert.rejects(runGpuAiPreflight({ apiKey: "bad key", fetchImpl: async () => { called = true; return json({}); } }));
  assert.equal(called, false);
});
