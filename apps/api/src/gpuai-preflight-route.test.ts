import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { app } from "./app.ts";
import { state } from "./lib/state.ts";
import { hashPassword, makeToken } from "./lib/auth.ts";
import { resetGpuAiPreflightCache } from "./routes/gpu-ai-preflight.ts";
import { auditLog, sessions, users } from "@axyron/db";

const KEY = "test-only-route-placeholder-key-123456789";
function createUser(role: "admin" | "user") {
  const id = randomUUID(); const now = new Date(); const token = makeToken();
  state.db.insert(users).values({ id, email: `${role}-${id}@test.local`, passwordHash: hashPassword("12345678Aa!"), role, status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  state.db.insert(sessions).values({ id: randomUUID(), userId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3600000), createdAt: now }).run();
  return { token };
}
const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
function mock(status = 200) {
  const calls: string[] = [];
  (globalThis as any).__axyronTestGpuAiFetch = async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (status !== 200) return j({ detail: `secret ${KEY}` }, status);
    const p = new URL(url).pathname;
    if (p.endsWith("/billing/spending-limit")) return j({ monthly_limit_dollars: 100, current_month_spend_dollars: 1, current_day_spend_cents: 100, daily_limit_dollars: 20 });
    return j({ data: [], next_cursor: null });
  };
  return calls;
}
const get = (token?: string) => app.request("/api/admin/gpu-ai/preflight", { headers: token ? { authorization: `Bearer ${token}` } : {} });
const cleanup = () => { delete (globalThis as any).__axyronTestGpuAiFetch; delete process.env.GPUAI_API_KEY; resetGpuAiPreflightCache(); };

test("preflight route: unauthenticated 401, non-admin 403, provider never called", async () => {
  const calls = mock(); process.env.GPUAI_API_KEY = KEY;
  try {
    assert.equal((await get()).status, 401);
    assert.equal((await get(createUser("user").token)).status, 403);
    assert.equal(calls.length, 0);
  } finally { cleanup(); }
});

test("preflight route: mutating methods are not routed", async () => {
  const calls = mock(); process.env.GPUAI_API_KEY = KEY; const admin = createUser("admin");
  try {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await app.request("/api/admin/gpu-ai/preflight", { method, headers: { authorization: `Bearer ${admin.token}` } });
      assert.ok(res.status === 404 || res.status === 405, `${method} -> ${res.status}`);
    }
    assert.equal(calls.length, 0);
  } finally { cleanup(); }
});

test("preflight route: missing key fails closed with 503 and no provider call", async () => {
  const calls = mock(); delete process.env.GPUAI_API_KEY; const admin = createUser("admin");
  try {
    const res = await get(admin.token);
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as any).error, "gpuai_api_key_not_configured");
    assert.equal(calls.length, 0);
  } finally { cleanup(); }
});

test("preflight route: admin gets report, GET-only provider calls, key absent, audit written", async () => {
  const calls = mock(); process.env.GPUAI_API_KEY = KEY; const admin = createUser("admin");
  try {
    const before = state.db.select().from(auditLog).all().length;
    const res = await get(admin.token);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes(KEY));
    const body = JSON.parse(text);
    assert.equal(body.ok, true); assert.equal(body.readOnly, true);
    assert.ok(calls.length === 5 && calls.every((c) => c.startsWith("GET https://api.gpu.ai/v1/")));
    const rows = state.db.select().from(auditLog).all().slice(before) as Array<{ action: string; targetId: string | null }>;
    assert.ok(rows.some((r) => r.action === "admin.request_started" && r.targetId === "/api/admin/gpu-ai/preflight"));
  } finally { cleanup(); }
});

test("preflight route: provider 401 becomes 502 with redacted coarse code", async () => {
  mock(401); process.env.GPUAI_API_KEY = KEY; const admin = createUser("admin");
  try {
    const res = await get(admin.token);
    assert.equal(res.status, 502);
    const text = await res.text();
    assert.ok(!text.includes(KEY) && !text.includes("secret"));
    assert.equal(JSON.parse(text).checks.spendingLimit.error, "provider_unauthorized");
  } finally { cleanup(); }
});
