import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { bodyLimit } from "./body-limit.ts";

test("body-limit rejects oversized declared content-length", async () => {
  const app = new Hono();
  app.use("*", async (c, next) => { c.header("x-request-id", "body-req-12345678"); await next(); });
  app.use("*", bodyLimit(10));
  app.post("/x", (c) => c.json({ ok: true }));
  const res = await app.request("/x", { method: "POST", headers: { "content-length": "999", "content-type": "application/json" }, body: "{}" });
  assert.equal(res.status, 413);
  const body = await res.json() as any;
  assert.equal(body.error, "payload_too_large");
  assert.equal(body.requestId, "body-req-12345678");
});

test("body-limit allows small requests", async () => {
  const app = new Hono();
  app.use("*", bodyLimit(100));
  app.post("/x", (c) => c.json({ ok: true }));
  const res = await app.request("/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }) });
  assert.equal(res.status, 200);
});


test("body-limit applies exact route overrides without widening other routes", async () => {
  const app = new Hono();
  app.use("*", bodyLimit(10, { "/transfer/part": 100 }));
  app.post("/transfer/part", (c) => c.json({ ok: true }));
  app.post("/other", (c) => c.json({ ok: true }));

  const transfer = await app.request("/transfer/part", {
    method: "POST",
    headers: { "content-length": "50", "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(transfer.status, 200);

  const other = await app.request("/other", {
    method: "POST",
    headers: { "content-length": "50", "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(other.status, 413);
});
