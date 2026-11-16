import test from "node:test";
import assert from "node:assert/strict";
import { app } from "./app.ts";

test("system live is healthy and returns request correlation", async () => {
  const response = await app.request("/api/system/live", { headers: { "x-request-id": "fixed-live-req-1234" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-request-id"), "fixed-live-req-1234");
  const body = await response.json() as any;
  assert.equal(body.ok, true);
  assert.equal(body.live, true);
  assert.equal(typeof body.timestamp, "string");
  assert.equal(typeof body.uptimeSec, "number");
  assert.equal(typeof body.version, "string");
});

test("system status reports runtime metadata without secrets", async () => {
  const response = await app.request("/api/system/status");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("x-request-id") || "", /^[A-Za-z0-9._:-]{8,}/);
  const body = await response.json() as any;
  assert.equal(body.ok, true);
  assert.equal(typeof body.env, "string");
  assert.ok(["sqlite", "postgres"].includes(String(body.dbMode)));
  assert.equal(typeof body.pid, "number");
  assert.equal(typeof body.uptimeSec, "number");
  assert.ok(!JSON.stringify(body).toLowerCase().includes("secret"));
  assert.ok(!JSON.stringify(body).toLowerCase().includes("token"));
});

test("system readiness reports a structured database state and correlation", async () => {
  const response = await app.request("/api/system/ready");
  assert.ok([200, 503].includes(response.status));
  assert.match(response.headers.get("x-request-id") || "", /^[A-Za-z0-9._:-]{8,}/);
  const body = await response.json() as { ok?: unknown; ready?: unknown; checks?: { database?: unknown; dbMode?: unknown } };
  assert.equal(typeof body.ok, "boolean");
  assert.equal(typeof body.ready, "boolean");
  assert.ok(["ok", "unavailable"].includes(String(body.checks?.database)));
  assert.ok(["sqlite", "postgres"].includes(String(body.checks?.dbMode)));
});
