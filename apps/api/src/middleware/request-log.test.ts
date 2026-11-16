import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { requestLog } from "./request-log.ts";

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

test("request-log includes authenticated actor without secrets", async () => {
  const logs: string[] = [];
  const orig = console.log;
  console.log = (msg?: any) => { logs.push(String(msg)); };
  try {
    const app = new Hono<{ Variables: { user: { id: string; role: string } } }>();
    app.use("*", async (c, next) => { c.set("user", { id: "u1", role: "admin" }); await next(); });
    app.use("*", requestLog);
    app.get("/a", (c) => c.json({ ok: true }));
    await app.request("/a");
    const entry = JSON.parse(logs[0]!);
    assert.equal(entry.actorId, "u1");
    assert.equal(entry.actorRole, "admin");
    assert.ok(!JSON.stringify(entry).includes("token"));
  } finally {
    console.log = orig;
  }
});
