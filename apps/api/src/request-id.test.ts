import test from "node:test";
import assert from "node:assert/strict";
import { app } from "./app.ts";

test("generates x-request-id when absent and echoes valid inbound id", async () => {
  const generated = await app.request("/api/health");
  const id = generated.headers.get("x-request-id");
  assert.match(id || "", /^[A-Za-z0-9-]{8,}/);
  const echoed = await app.request("/api/health", { headers: { "x-request-id": "client-correlation-001" } });
  assert.equal(echoed.headers.get("x-request-id"), "client-correlation-001");
});

test("sanitizes unsafe inbound x-request-id", async () => {
  const res = await app.request("/api/health", { headers: { "x-request-id": "bad id <script>" } });
  const id = res.headers.get("x-request-id") || "";
  assert.notEqual(id, "bad id <script>");
  assert.match(id, /^[A-Za-z0-9._:-]{8,}/);
});

test("404 responses include request id for correlation", async () => {
  const res = await app.request("/api/nope-nope", { headers: { "x-request-id": "missing-route-123456" } });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("x-request-id"), "missing-route-123456");
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.error, "not_found");
  assert.equal(body.requestId, "missing-route-123456");
});
