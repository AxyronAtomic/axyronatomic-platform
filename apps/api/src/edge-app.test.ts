import test from "node:test";
import assert from "node:assert/strict";
import edge from "./edge-app.ts";

test("Edge health endpoint does not require Node runtime bindings", async () => {
  const response = await edge.request("https://edge.example/api/health", {}, {});
  assert.equal(response.status, 200);
  assert.match(response.headers.get("x-request-id") || "", /^[A-Za-z0-9._:-]{8,}/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok((response.headers.get("content-security-policy") || "").includes("default-src 'none'"));
  const body = await response.json() as { runtime: string; nodeApiConfigured: boolean };
  assert.equal(body.runtime, "edge");
  assert.equal(body.nodeApiConfigured, false);
});

test("Edge gateway fails closed when Node API origin is absent", async () => {
  const response = await edge.request("https://edge.example/api/account", { headers: { "x-request-id": "edge-missing-origin-1" } }, {});
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("x-request-id"), "edge-missing-origin-1");
  const body = await response.json() as { error: string; requestId?: string };
  assert.equal(body.error, "node_api_origin_not_configured");
  assert.equal(body.requestId, "edge-missing-origin-1");
});

test("Edge gateway rejects non-HTTPS upstream origins", async () => {
  const response = await edge.request("https://edge.example/api/account", {}, { NODE_API_ORIGIN: "http://api.example" });
  assert.equal(response.status, 500);
  assert.match(response.headers.get("x-request-id") || "", /^[A-Za-z0-9._:-]{8,}/);
  assert.equal((await response.json() as { error: string }).error, "node_api_origin_invalid");
});

test("Edge gateway forwards request id and enforces security headers on upstream response", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    assert.equal(req.headers.get("x-request-id"), "edge-proxy-req-12345");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await edge.request("https://edge.example/api/auth/me", { headers: { "x-request-id": "edge-proxy-req-12345" } }, { NODE_API_ORIGIN: "https://api.internal.example" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-request-id"), "edge-proxy-req-12345");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
