import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { readJsonBodySafe, readTextBodySafe, resolveMaxJsonBytes } from "./safe-json.ts";

test("resolveMaxJsonBytes clamps invalid values", () => {
  assert.equal(resolveMaxJsonBytes(100), 100);
  assert.ok(resolveMaxJsonBytes(0) > 0);
  assert.ok(resolveMaxJsonBytes(-1) > 0);
});

test("readJsonBodySafe parses valid JSON", async () => {
  const app = new Hono();
  app.post("/", async (c) => {
    const r = await readJsonBodySafe(c, 1024);
    return c.json(r);
  });
  const res = await app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }) });
  const body = await res.json() as any;
  assert.equal(body.ok, true);
  assert.deepEqual(body.data, { a: 1 });
});

test("readJsonBodySafe rejects malformed JSON", async () => {
  const app = new Hono();
  app.post("/", async (c) => c.json(await readJsonBodySafe(c, 1024)));
  const res = await app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" });
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.error, "invalid_json");
});

test("readJsonBodySafe rejects oversized body without content-length", async () => {
  const app = new Hono();
  app.post("/", async (c) => c.json(await readJsonBodySafe(c, 10)));
  const res = await app.request("/", { method: "POST", body: "x".repeat(20) });
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.error, "payload_too_large");
});

test("readJsonBodySafe rejects oversized declared content-length", async () => {
  const app = new Hono();
  app.post("/", async (c) => c.json(await readJsonBodySafe(c, 10)));
  const res = await app.request("/", { method: "POST", headers: { "content-length": "999" }, body: "{}" });
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.error, "payload_too_large");
});


test("readTextBodySafe enforces streamed byte limit without Content-Length", async () => {
  const app = new Hono();
  app.post("/", async (c) => c.json(await readTextBodySafe(c, 8)));
  const res = await app.request("/", { method: "POST", body: "123456789" });
  const body = await res.json() as any;
  assert.deepEqual(body, { ok: false, error: "payload_too_large" });
});

test("readTextBodySafe measures UTF-8 bytes rather than JavaScript characters", async () => {
  const app = new Hono();
  app.post("/", async (c) => c.json(await readTextBodySafe(c, 3)));
  const res = await app.request("/", { method: "POST", body: "éé" });
  const body = await res.json() as any;
  assert.deepEqual(body, { ok: false, error: "payload_too_large" });
});

test("readTextBodySafe returns exact text for valid bounded payload", async () => {
  const app = new Hono();
  app.post("/", async (c) => c.json(await readTextBodySafe(c, 16)));
  const res = await app.request("/", { method: "POST", body: "{\\"ok\\":true}" });
  const body = await res.json() as any;
  assert.deepEqual(body, { ok: true, text: "{\\"ok\\":true}" });
});
