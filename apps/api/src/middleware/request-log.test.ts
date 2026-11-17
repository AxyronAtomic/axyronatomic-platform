import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { redactLogPath, requestLog } from "./request-log.ts";

test("redactLogPath replaces UUIDs to reduce cardinality", () => {
  assert.equal(redactLogPath("/api/chat/conversations/550e8400-e29b-41d4-a716-446655440000/messages"), "/api/chat/conversations/:id/messages");
  assert.equal(redactLogPath("/api/x/0123456789abcdef0123456789abcdef"), "/api/x/:id");
});

test("request-log records completion with status and request id", async () => {
  const logs: string[] = [];
  const orig = console.log;
  console.log = (msg?: any) => { logs.push(String(msg)); };
  try {
    const app = new Hono();
    app.use("*", async (c, next) => { c.header("x-request-id", "req-test-123456"); await next(); });
    app.use("*", requestLog);
    app.get("/x", (c) => c.json({ ok: true }));
    const res = await app.request("/x");
    assert.equal(res.status, 200);
    assert.equal(logs.length, 1);
    const entry = JSON.parse(logs[0]!);
    assert.equal(entry.event, "api.request");
    assert.equal(entry.path, "/x");
    assert.equal(entry.status, 200);
    assert.equal(entry.requestId, "req-test-123456");
    assert.equal(typeof entry.durationMs, "number");
  } finally {
    console.log = orig;
  }
});

test("request-log redacts UUID path params and includes authenticated actor without secrets", async () => {
  const logs: string[] = [];
  const orig = console.log;
  console.log = (msg?: any) => { logs.push(String(msg)); };
  try {
    const app = new Hono<{ Variables: { user: { id: string; role: string } } }>();
    app.use("*", async (c, next) => { c.set("user", { id: "u1", role: "admin" }); await next(); });
    app.use("*", requestLog);
    app.get("/api/items/550e8400-e29b-41d4-a716-446655440000", (c) => c.json({ ok: true }));
    await app.request("/api/items/550e8400-e29b-41d4-a716-446655440000");
    const entry = JSON.parse(logs[0]!);
    assert.equal(entry.path, "/api/items/:id");
    assert.equal(entry.actorId, "u1");
    assert.equal(entry.actorRole, "admin");
    assert.ok(!JSON.stringify(entry).includes("token"));
  } finally {
    console.log = orig;
  }
});
